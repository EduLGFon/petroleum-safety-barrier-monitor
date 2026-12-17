import {
  getSyncRecentChanges,
  listSyncChanges,
  summarizeAuditRows,
} from "./sync-read.ts";

import { assertStrictEquals } from "jsr:@std/assert@^1";

import { queryRows } from "../db.ts";
import { MONITORED_CRITICALITY_SQL } from "./where.ts";

Deno.test("getSyncRecentChanges (unit) carries monitored predicate", async () => {
  const sqls: string[] = [];
  const stub = ((sql: string) => {
    sqls.push(sql);
    if (sql.includes("barrier_status_history")) {
      return [{
        barrier_id: 1,
        tag: "T",
        location: "L",
        status: "Disp",
        note: "x",
        changed_at: "2026-01-01T00:00:00.000Z",
      }];
    }
    return [];
  }) as unknown as typeof queryRows;
  const changes = await getSyncRecentChanges(8, stub);
  if (changes.length !== 1) throw new Error("change count");
  if (sqls.length !== 2) throw new Error("query count");
  for (const sql of sqls) {
    if (!sql.includes(MONITORED_CRITICALITY_SQL)) {
      throw new Error("monitored predicate missing");
    }
  }
});

Deno.test("listSyncChanges (unit) carries monitored predicate", async () => {
  const sqls: string[] = [];
  const stub = ((sql: string) => {
    sqls.push(sql);
    if (sql.includes("from sync_state where id")) {
      return [{
        id: 1,
        scope: "s",
        status: "ok",
        inserts: 0,
        updates: 0,
        deletes: 0,
        skips: 0,
        note: "",
        started_at: "2026-01-01T00:00:00.000Z",
        finished_at: "2026-01-01T00:05:00.000Z",
      }];
    }
    if (sql.includes("count(*) over ()")) {
      return [{
        barrier_id: 1,
        tag: "T",
        location: "L",
        kind: "new",
        old_availability_id: null,
        new_availability_id: 1,
        old_status: null,
        new_status: "Disp",
        changed_fields: [],
        created_at: "2026-01-01T00:00:00.000Z",
        run_id: 1,
        criticality_id: 0,
        full_count: "1",
      }];
    }
    return [];
  }) as unknown as typeof queryRows;
  const result = await listSyncChanges({ runId: 1 }, stub);
  assertStrictEquals(result.total, 1);
  assertStrictEquals(result.items.length, 1);
  const barrierSqls = sqls.filter((s) => s.includes("barriers b"));
  if (barrierSqls.length === 0) throw new Error("no barrier sql");
  for (const sql of barrierSqls) {
    if (!sql.includes(MONITORED_CRITICALITY_SQL)) {
      throw new Error("monitored predicate missing");
    }
  }
});

Deno.test("summarizeAuditRows (unit) carries monitored predicate", async () => {
  const sqls: string[] = [];
  const stub = ((sql: string) => {
    sqls.push(sql);
    if (sql.includes("group by c.kind")) {
      return [{ kind: "new", n: 1 }];
    }
    if (sql.includes("group by coalesce(ns.label")) {
      return [{ label: "Disp", n: 1 }];
    }
    return [{ n: 1 }];
  }) as unknown as typeof queryRows;
  const summary = await summarizeAuditRows(1, null, null, stub);
  assertStrictEquals(summary.total, 1);
  assertStrictEquals(summary.critical, 1);
  for (const sql of sqls) {
    if (!sql.includes(MONITORED_CRITICALITY_SQL)) {
      throw new Error("monitored predicate missing");
    }
  }
});
