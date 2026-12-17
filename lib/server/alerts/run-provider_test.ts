// Unit tests for the provider cycle - fake store + fake sender, no DB.
import type { AlertStore, UnsentAlert } from "./store.ts";

import { assertStrictEquals } from "jsr:@std/assert@^1";

import type { WireBarrier } from "../../wireTypes.ts";

import { runProviderCycle } from "./run-provider.ts";
import type { AlertRule } from "../sql/alert_rules.ts";

import { dedupKey } from "./store.ts";

function wire(over: Partial<WireBarrier> = {}): WireBarrier {
  return {
    id: 1,
    tag: "TAG-001",
    typologyId: 0,
    locationId: 1,
    locDescId: 0,
    criticalityId: 1,
    categoryId: 1,
    groupingId: 0,
    ownerId: -1,
    availabilityId: 5,
    comments: "",
    actionPlan: "",
    statusSince: "2026-10-14",
    statusHistory: [],
    origin: "",
    externalCode: "EXT-001",
    locationName: "",
    installLocal: "",
    equipTypology: "",
    fieldInstalled: "",
    fieldOperational: "",
    opStatus: "",
    hasMaintPlan: "",
    planFollowed: "",
    failureFree: "",
    maintStatus: "",
    hasContingency: "",
    contingencyDesc: "",
    evidenceCode: "",
    degradationDesc: "",
    extraComments: "",
    ...over,
  };
}

function fakeStore(events: UnsentAlert[] = []): AlertStore & {
  accepted: number[];
  posted: number;
} {
  const store = {
    accepted: [] as number[],
    posted: 0,
    watermark() {
      return Promise.resolve(null);
    },
    recentTransitions() {
      return Promise.resolve([]);
    },
    enqueue() {
      return Promise.resolve(0);
    },
    listUnsent() {
      return Promise.resolve(events);
    },
    countDead() {
      return Promise.resolve(0);
    },
    markDelivered() {
      return Promise.resolve();
    },
    markFailed() {
      return Promise.resolve();
    },
    reprocessDeadLetters() {
      return Promise.resolve(0);
    },
    markProviderAccepted(id: number) {
      store.accepted.push(id);
      return Promise.resolve();
    },
  } as unknown as AlertStore & { accepted: number[]; posted: number };
  return store;
}

function unsent(
  over: Partial<UnsentAlert> = {},
): UnsentAlert {
  return {
    id: 10,
    barrierId: 1,
    transitionDate: "2026-10-14",
    statusId: 5,
    dedupKey: dedupKey(1, "2026-10-14", 5),
    payload: {
      tag: "TAG-001",
      location: "L-01",
      availability: "Indisponivel",
      criticality: "A",
      urgency: "critical",
      attempts: 0,
      lastError: null,
      deadLetter: false,
      delivered: [],
    },
    ...over,
  };
}

Deno.test("provider cycle posts violada with messaging when phone exists", async () => {
  const store = fakeStore([unsent()]);
  const seen: string[][] = [];
  const result = await runProviderCycle({
    store,
    loadBarriers: () => Promise.resolve(new Map([[1, wire()]])),
    sender: {
      post: (payload) => {
        seen.push(payload.canais);
        return Promise.resolve({
          ok: true,
          duplicado: false,
          parcial: false,
          enfileirados: payload.destinatarios.length,
          fila_ids: [],
          por_canal: {},
          rejeitados: [],
          avisos: [],
          aviso_token: null,
          mensagem: "ok",
        });
      },
    },
    recipients: [{ email: "a@example.com", phone: "5527999999999" }],
    companyId: 1,
    dryRun: false,
    statusInfo: {
      labelOf: () => "Indisponivel",
      compliantOf: () => false,
    },
  });
  assertStrictEquals(result.sent, 1);
  assertStrictEquals(result.posted, 1);
  assertStrictEquals(seen[0]!.join(","), "email,whatsapp");
});

Deno.test("provider cycle keeps degraded email-only", async () => {
  const store = fakeStore([unsent({ statusId: 4 })]);
  const seen: string[][] = [];
  const result = await runProviderCycle({
    store,
    loadBarriers: () =>
      Promise.resolve(new Map([[1, wire({ availabilityId: 4 })]])),
    sender: {
      post: (payload) => {
        seen.push(payload.canais);
        return Promise.resolve({
          ok: true,
          duplicado: false,
          parcial: false,
          enfileirados: 1,
          fila_ids: [],
          por_canal: {},
          rejeitados: [],
          avisos: [],
          aviso_token: null,
          mensagem: "ok",
        });
      },
    },
    recipients: [{ email: "a@example.com", phone: "5527999999999" }],
    companyId: 1,
    dryRun: false,
    statusInfo: {
      labelOf: () => "Degradado",
      compliantOf: () => false,
    },
  });
  assertStrictEquals(result.sent, 1);
  assertStrictEquals(seen[0]!.join(","), "email");
});

Deno.test("provider cycle accepts planned stop without posting", async () => {
  const store = fakeStore([unsent({ statusId: 1 })]);
  let posts = 0;
  const result = await runProviderCycle({
    store,
    loadBarriers: () =>
      Promise.resolve(new Map([[1, wire({ availabilityId: 1 })]])),
    sender: {
      post: () => {
        posts++;
        return Promise.reject(new Error("must not post"));
      },
    },
    recipients: [{ email: "a@example.com" }],
    companyId: 1,
    dryRun: false,
  });
  assertStrictEquals(posts, 0);
  assertStrictEquals(result.sent, 1);
});

Deno.test("provider cycle sends only recipients scoped to the barrier station", async () => {
  const store = fakeStore([unsent()]);
  const seen: string[][] = [];
  const result = await runProviderCycle({
    store,
    loadBarriers: () =>
      Promise.resolve(new Map([[1, wire({ locationId: 1 })]])),
    sender: {
      post: (payload) => {
        seen.push(
          payload.destinatarios
            .filter((dest) => dest.canal === "email")
            .map((dest) => dest.valor),
        );
        return Promise.resolve({
          ok: true,
          duplicado: false,
          parcial: false,
          enfileirados: payload.destinatarios.length,
          fila_ids: [],
          por_canal: {},
          rejeitados: [],
          avisos: [],
          aviso_token: null,
          mensagem: "ok",
        });
      },
    },
    recipients: [
      { email: "one@example.com", locationIds: [1] },
      { email: "two@example.com", locationIds: [2] },
    ],
    companyId: 1,
    dryRun: false,
    statusInfo: {
      labelOf: () => "Indisponivel",
      compliantOf: () => false,
    },
  });
  assertStrictEquals(result.posted, 1);
  assertStrictEquals(seen.length, 1);
  assertStrictEquals(seen[0]!.join(","), "one@example.com");
});

Deno.test("provider cycle delivers to admins without a station scope", async () => {
  const store = fakeStore([unsent()]);
  const seen: string[][] = [];
  await runProviderCycle({
    store,
    loadBarriers: () =>
      Promise.resolve(new Map([[1, wire({ locationId: 1 })]])),
    sender: {
      post: (payload) => {
        seen.push(
          payload.destinatarios
            .filter((dest) => dest.canal === "email")
            .map((dest) => dest.valor),
        );
        return Promise.resolve({
          ok: true,
          duplicado: false,
          parcial: false,
          enfileirados: payload.destinatarios.length,
          fila_ids: [],
          por_canal: {},
          rejeitados: [],
          avisos: [],
          aviso_token: null,
          mensagem: "ok",
        });
      },
    },
    recipients: [
      { email: "admin@example.com", locationIds: null },
      { email: "two@example.com", locationIds: [2] },
    ],
    companyId: 1,
    dryRun: false,
    statusInfo: {
      labelOf: () => "Indisponivel",
      compliantOf: () => false,
    },
  });
  assertStrictEquals(seen.length, 1);
  assertStrictEquals(seen[0]!.join(","), "admin@example.com");
});

Deno.test("provider cycle accepts an event with no station audience once", async () => {
  const store = fakeStore([unsent()]);
  let posts = 0;
  const logs: string[] = [];
  const result = await runProviderCycle({
    store,
    loadBarriers: () =>
      Promise.resolve(new Map([[1, wire({ locationId: 1 })]])),
    sender: {
      post: () => {
        posts++;
        return Promise.reject(new Error("must not post"));
      },
    },
    recipients: [{ email: "two@example.com", locationIds: [2] }],
    companyId: 1,
    dryRun: false,
    logger: (line) => logs.push(line),
    statusInfo: {
      labelOf: () => "Indisponivel",
      compliantOf: () => false,
    },
  });
  assertStrictEquals(posts, 0);
  assertStrictEquals(result.posted, 0);
  assertStrictEquals(result.skippedNoAudience, 1);
  assertStrictEquals(store.accepted.length, 1);
  assertStrictEquals(store.accepted[0], 10);
  assertStrictEquals(logs.some((line) => line.includes("no audience")), true);
});

Deno.test("provider cycle first run with null watermark uses runStart for detect", async () => {
  let seenSince: string | null = "unset";
  const store = {
    watermark() {
      return Promise.resolve(null);
    },
    recentTransitions(since: string | null) {
      seenSince = since;
      return Promise.resolve([]);
    },
    enqueue() {
      return Promise.resolve(0);
    },
    listUnsent() {
      return Promise.resolve([]);
    },
    countDead() {
      return Promise.resolve(0);
    },
    markDelivered() {
      return Promise.resolve();
    },
    markFailed() {
      return Promise.resolve();
    },
    reprocessDeadLetters() {
      return Promise.resolve(0);
    },
    markProviderAccepted() {
      return Promise.resolve();
    },
  } as unknown as AlertStore;
  const today = new Date().toISOString().slice(0, 10);
  await runProviderCycle({
    store,
    loadBarriers: () => Promise.resolve(new Map()),
    sender: { post: () => Promise.resolve({} as never) },
    recipients: [],
    companyId: 1,
    now: () => new Date(),
    dryRun: true,
  });
  assertStrictEquals(seenSince, today);
});

Deno.test("provider cycle watermark advances to max transition date", async () => {
  const store = {
    watermark() {
      return Promise.resolve(null);
    },
    recentTransitions() {
      return Promise.resolve([
        { barrierId: 1, transitionDate: "2026-10-20", statusId: 5 },
      ]);
    },
    enqueue() {
      return Promise.resolve(0);
    },
    listUnsent() {
      return Promise.resolve([]);
    },
    countDead() {
      return Promise.resolve(0);
    },
    markDelivered() {
      return Promise.resolve();
    },
    markFailed() {
      return Promise.resolve();
    },
    reprocessDeadLetters() {
      return Promise.resolve(0);
    },
    markProviderAccepted() {
      return Promise.resolve();
    },
  } as unknown as AlertStore;
  const result = await runProviderCycle({
    store,
    loadBarriers: () => Promise.resolve(new Map([[1, wire()]])),
    sender: { post: () => Promise.resolve({} as never) },
    recipients: [{ email: "a@example.com" }],
    companyId: 1,
    dryRun: true,
  });
  assertStrictEquals(result.watermark, "2026-10-20");
});

Deno.test("provider cycle paginates and dedups unsent events", async () => {
  const events: UnsentAlert[] = Array.from(
    { length: 250 },
    (_, i) => unsent({ id: i + 1 }),
  );
  const store = {
    watermark() {
      return Promise.resolve(null);
    },
    recentTransitions() {
      return Promise.resolve([]);
    },
    enqueue() {
      return Promise.resolve(0);
    },
    listUnsent(batch: number, offset: number) {
      return Promise.resolve(events.slice(offset, offset + batch));
    },
    countDead() {
      return Promise.resolve(0);
    },
    markDelivered() {
      return Promise.resolve();
    },
    markFailed() {
      return Promise.resolve();
    },
    reprocessDeadLetters() {
      return Promise.resolve(0);
    },
    markProviderAccepted() {
      return Promise.resolve();
    },
  } as unknown as AlertStore;
  const posts: number[] = [];
  const result = await runProviderCycle({
    store,
    loadBarriers: () => Promise.resolve(new Map([[1, wire()]])),
    sender: {
      post: () => {
        posts.push(1);
        return Promise.resolve({
          ok: true,
          duplicado: false,
          parcial: false,
          enfileirados: 1,
          fila_ids: [],
          por_canal: {},
          rejeitados: [],
          avisos: [],
          aviso_token: null,
          mensagem: "ok",
        } as never);
      },
    },
    recipients: [{ email: "a@example.com" }],
    companyId: 1,
    dryRun: false,
    statusInfo: { labelOf: () => "Indisponivel", compliantOf: () => false },
  });
  assertStrictEquals(result.posted, 250);
});

Deno.test("provider cycle POST timeout marks failed for retry", async () => {
  const marked: string[] = [];
  const store = {
    watermark() {
      return Promise.resolve(null);
    },
    recentTransitions() {
      return Promise.resolve([]);
    },
    enqueue() {
      return Promise.resolve(0);
    },
    listUnsent() {
      return Promise.resolve([unsent()]);
    },
    countDead() {
      return Promise.resolve(0);
    },
    markDelivered() {
      return Promise.resolve();
    },
    markFailed(_id: number, msg: string) {
      marked.push(msg);
      return Promise.resolve();
    },
    reprocessDeadLetters() {
      return Promise.resolve(0);
    },
    markProviderAccepted() {
      return Promise.resolve();
    },
  } as unknown as AlertStore;
  const result = await runProviderCycle({
    store,
    loadBarriers: () => Promise.resolve(new Map([[1, wire()]])),
    sender: { post: () => new Promise(() => {}) },
    recipients: [{ email: "a@example.com" }],
    companyId: 1,
    dryRun: false,
    statusInfo: { labelOf: () => "Indisponivel", compliantOf: () => false },
  });
  assertStrictEquals(result.failed, 1);
  assertStrictEquals(marked.length, 1);
  assertStrictEquals(marked[0]!.includes("timed out"), true);
});

Deno.test("provider cycle skips stale reminders for non-critical barriers", async () => {
  const rule = {
    id: 1,
    name: "r",
    category_id: null,
    to_status_id: null,
    critical_only: false,
    include_recovery: false,
    stale_days: 1,
    notify_immediate: false,
    active: true,
    description: "",
    category_ids: null,
    from_status_ids: null,
    to_status_ids: null,
    location_ids: null,
    criticality_ids: null,
    typology_ids: null,
    grouping_ids: null,
    owner_ids: null,
    urgency: "any",
    only_no_action_plan: false,
    on_transition: true,
    cooldown_minutes: null,
    max_per_day: null,
    quiet_start_hour: null,
    quiet_end_hour: null,
    active_days: null,
    priority: 0,
    valid_from: null,
    valid_to: null,
    stale_repeat_days: null,
    last_triggered_at: null,
    created_at: "",
    updated_at: "",
  } as unknown as AlertRule;
  const store = {
    watermark() {
      return Promise.resolve(null);
    },
    recentTransitions() {
      return Promise.resolve([]);
    },
    enqueue() {
      return Promise.resolve(0);
    },
    listUnsent() {
      return Promise.resolve([]);
    },
    countDead() {
      return Promise.resolve(0);
    },
    markDelivered() {
      return Promise.resolve();
    },
    markFailed() {
      return Promise.resolve();
    },
    reprocessDeadLetters() {
      return Promise.resolve(0);
    },
    markProviderAccepted() {
      return Promise.resolve();
    },
  } as unknown as AlertStore;
  const result = await runProviderCycle({
    store,
    loadBarriers: () =>
      Promise.resolve(new Map([[1, wire({ criticalityId: 3 })]])),
    sender: { post: () => Promise.resolve({} as never) },
    recipients: [],
    companyId: 1,
    dryRun: true,
    rules: [rule],
    hasAnyRule: true,
    listStale: () =>
      Promise.resolve([{ id: 1, categoryId: 1, statusSince: "2026-01-01" }]),
    now: () => new Date("2026-10-20T00:00:00Z"),
  });
  assertStrictEquals(result.detected, 0);
});
