// Alert events SQL - the real AlertStore over alert_events.
// This is why it exists: enqueue is INSERT ... ON CONFLICT DO NOTHING on
// the UNIQUE dedup_key (reruns enqueue zero), sends flip sent_at, failures
// accumulate in the payload until the dead-letter budget is spent.
import type {
  AlertPayload,
  AlertStore,
  NewAlertEvent,
  TransitionCandidate,
  UnsentAlert,
} from "../alerts/store.ts";

import { queryRows } from "../db.ts";

interface EventRow {
  id: number;
  barrier_id: number | null;
  transition_date: string;
  status_id: number;
  dedup_key: string;
  payload: AlertPayload;
}

function toUnsent(r: EventRow): UnsentAlert {
  return {
    id: r.id,
    barrierId: r.barrier_id,
    transitionDate: typeof r.transition_date === "string"
      ? r.transition_date.slice(0, 10)
      : String(r.transition_date).slice(0, 10),
    statusId: r.status_id,
    dedupKey: r.dedup_key,
    payload: r.payload,
  };
}

export const sqlAlertStore: AlertStore = {
  async watermark(): Promise<string | null> {
    const rows = await queryRows<{ max: string | null }>(
      `select max(transition_date)::text as max from alert_events`,
    );
    return rows[0]?.max ?? null;
  },

  async recentTransitions(
    since: string | null,
    onlyBarrierIds?: number[],
    opts?: {
      limit?: number;
      after?: { date: string; id: number } | null;
    },
  ): Promise<TransitionCandidate[]> {
    const limit = Math.min(
      20000,
      Math.max(1, Math.floor(opts?.limit ?? 20000) || 20000),
    );
    const after = opts?.after ?? null;
    const args: unknown[] = [since, onlyBarrierIds ?? null];
    let cursor = "";
    if (after !== null) {
      args.push(after.date, after.id);
      cursor = ` and (h.date, h.id) > ($${
        args.length - 1
      }::date, $${args.length})`;
    }
    const rows = await queryRows<{
      id: number;
      barrier_id: number;
      transition_date: string;
      status_id: number;
    }>(
      `select h.id, h.barrier_id, h.date::text as transition_date, h.status_id
       from barrier_status_history h
       join barriers b on b.id = h.barrier_id
       where ($1::date is null or h.date >= $1::date)
         and ($2::int[] is null or h.barrier_id = any($2))
         and b.criticality_id in (0, 1)${cursor}
       order by h.date, h.id
       limit ${limit}`,
      args,
    );
    return rows
      .map((r) => ({
        id: r.id,
        barrierId: r.barrier_id,
        transitionDate: r.transition_date.slice(0, 10),
        statusId: r.status_id,
      }));
  },

  async enqueue(events: NewAlertEvent[]): Promise<number> {
    if (events.length === 0) return 0;
    let total = 0;
    for (let off = 0; off < events.length; off += 500) {
      const chunk = events.slice(off, off + 500);
      const values: string[] = [];
      const args: unknown[] = [];
      for (const e of chunk) {
        args.push(
          e.barrierId,
          e.transitionDate,
          e.statusId,
          e.dedupKey,
          e.payload,
          e.kind ?? "barrier_transition",
        );
        const base = args.length - 6;
        values.push(
          `($${base + 1}, $${base + 2}::date, $${base + 3}, $${base + 4}, $${
            base + 5
          }::jsonb, $${base + 6})`,
        );
      }
      const rows = await queryRows<{ id: number }>(
        `insert into alert_events
           (barrier_id, transition_date, status_id, dedup_key, payload, kind)
         values ${values.join(", ")}
         on conflict (dedup_key) do nothing
         returning id`,
        args,
      );
      total += rows.length;
    }
    return total;
  },

  async listUnsent(limit = 200, offset = 0): Promise<UnsentAlert[]> {
    const rows = await queryRows<EventRow>(
      `select id, barrier_id, transition_date::text as transition_date,
              status_id, dedup_key, payload
       from alert_events
       where sent_at is null
         and coalesce((payload->>'dead_letter')::boolean, false) = false
       order by id
       limit $1 offset $2`,
      [limit, offset],
    );
    return rows.map(toUnsent);
  },

  async countDead(): Promise<number> {
    const rows = await queryRows<{ n: string }>(
      `select count(*)::text as n from alert_events
       where sent_at is null
         and coalesce((payload->>'dead_letter')::boolean, false) = true`,
    );
    return Number(rows[0]?.n ?? 0);
  },

  async markDelivered(
    id: number,
    email: string,
    complete: boolean,
  ): Promise<void> {
    await queryRows(
      `update alert_events
       set payload = payload || jsonb_build_object(
         'delivered',
         (select coalesce(jsonb_agg(distinct v), '[]'::jsonb)
          from jsonb_array_elements_text(
            coalesce(payload->'delivered', '[]'::jsonb) || to_jsonb($2::text)
          ) as v)
       ),
       sent_at = case when $3 then now() else sent_at end
       where id = $1`,
      [id, email, complete],
    );
  },

  async markFailed(
    id: number,
    error: string,
    deadLetter: boolean,
  ): Promise<void> {
    await queryRows(
      `update alert_events
       set payload = payload || jsonb_build_object(
         'attempts', coalesce((payload->>'attempts')::int, 0) + 1,
         'last_error', $2::text,
         'dead_letter', $3::boolean
       )
       where id = $1`,
      [id, error.slice(0, 2000), deadLetter],
    );
  },

  async reprocessDeadLetters(): Promise<number> {
    const rows = await queryRows<{ id: number }>(
      `update alert_events
       set payload = payload || jsonb_build_object(
         'attempts', 0, 'last_error', null, 'dead_letter', false
       )
       where sent_at is null
         and coalesce((payload->>'dead_letter')::boolean, false) = true
       returning id`,
    );
    return rows.length;
  },

  // markProviderAccepted: provider 202 receipt. Stores the correlation id
  // + parcial flag in columns (direct + list lookup) and merges the full
  // response into payload for audit. Sets sent_at: the event is accepted.
  async markProviderAccepted(
    id: number,
    receipt: {
      correlationId?: string;
      parcial: boolean;
      eventoId?: number;
      idempotencyKey?: string;
      enfileirados: number;
      rejeitados: unknown;
      avisos: unknown;
    },
  ): Promise<void> {
    await queryRows(
      `update alert_events
       set provider_correlation_id = $2,
           provider_parcial = $3,
           payload = payload || jsonb_build_object(
             'provider_evento_id', $4::bigint,
             'provider_idempotency_key', $5::text,
             'provider_enfileirados', $6::int,
             'provider_rejeitados', $7::jsonb,
             'provider_avisos', $8::jsonb
           ),
           sent_at = now()
       where id = $1`,
      [
        id,
        receipt.correlationId ?? null,
        receipt.parcial,
        receipt.eventoId ?? null,
        receipt.idempotencyKey ?? null,
        receipt.enfileirados,
        JSON.stringify(receipt.rejeitados ?? []),
        JSON.stringify(receipt.avisos ?? []),
      ],
    );
  },

  async countRuleEvents(
    ruleId: number,
    barrierId: number,
    sinceIso: string,
  ): Promise<number> {
    const rows = await queryRows<{ n: string }>(
      `select count(*)::text as n from alert_events
       where barrier_id = $1
         and (payload->>'ruleId') = $2::text
         and created_at >= $3::timestamptz`,
      [barrierId, String(ruleId), sinceIso],
    );
    return Number(rows[0]?.n ?? 0);
  },

  // countRuleEventsBulk: one GROUP BY for a whole cycle's (rule, barriers,
  // window) checks instead of one query per candidate. Missing barriers
  // are absent from the map (read as 0 by the caller).
  async countRuleEventsBulk(
    ruleId: number,
    barrierIds: number[],
    sinceIso: string,
  ): Promise<Record<number, number>> {
    const unique = [...new Set(barrierIds)].filter((n) => Number.isInteger(n));
    if (unique.length === 0) return {};
    const out: Record<number, number> = {};
    for (let at = 0; at < unique.length; at += 2000) {
      const chunk = unique.slice(at, at + 2000);
      const rows = await queryRows<{ barrier_id: number; n: number }>(
        `select barrier_id, count(*)::int as n from alert_events
         where barrier_id = any($1::int[])
           and (payload->>'ruleId') = $2::text
           and created_at >= $3::timestamptz
         group by barrier_id`,
        [chunk, String(ruleId), sinceIso],
      );
      for (const r of rows) out[r.barrier_id] = r.n;
    }
    return out;
  },
};
