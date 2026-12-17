// Unit tests for lib/api/mock.ts - monitoring scope (criticality A/ESO only).
import { assert, assertEquals } from "jsr:@std/assert@^1";

import { isCriticalRankId } from "../enums.ts";

import { getWireBarriers } from "../data.ts";

import { mockAdapter } from "./mock.ts";

const monitoredActiveCount =
  getWireBarriers().filter((w) =>
    isCriticalRankId(w.criticalityId) &&
    (w.isActive ?? true) && (w.deletedAt ?? null) === null
  ).length;

Deno.test("mock getBarriers excludes non-monitored criticalities", async () => {
  const res = await mockAdapter.getBarriers({ pageSize: 100000 });
  assertEquals(res.total, monitoredActiveCount);
  for (const b of res.items) {
    // Criticality resolves to ESO or A for every monitored row.
    assert(b.criticality === "ESO" || b.criticality === "A");
  }
});

Deno.test("mock getBarrierIds excludes non-monitored criticalities", async () => {
  const ids = await mockAdapter.getBarrierIds({});
  assertEquals(ids.length, monitoredActiveCount);
  const nonMonitoredIds = new Set(
    getWireBarriers()
      .filter((w) => !isCriticalRankId(w.criticalityId))
      .map((w) => w.id),
  );
  for (const id of ids) {
    assert(!nonMonitoredIds.has(id));
  }
});

Deno.test("mock getAllBarriers excludes non-monitored criticalities", async () => {
  const all = await mockAdapter.getAllBarriers({});
  assertEquals(all.length, monitoredActiveCount);
});

Deno.test("mock id-selected export drops non-monitored ids silently", async () => {
  const nonMonitored = getWireBarriers().find((w) =>
    !isCriticalRankId(w.criticalityId)
  );
  assert(nonMonitored !== undefined);
  const selected = [1, nonMonitored!.id, 2];
  const rows = await mockAdapter.getAllBarriers({ ids: selected });
  for (const r of rows) {
    assert(r.id !== nonMonitored!.id);
  }
});

Deno.test("mock getBarrierById keeps detail available for non-monitored barrier", async () => {
  const nonMonitored = getWireBarriers().find((w) =>
    !isCriticalRankId(w.criticalityId)
  );
  assert(nonMonitored !== undefined);
  const detail = await mockAdapter.getBarrierById(nonMonitored!.id);
  assert(detail !== null);
  assertEquals(detail!.id, nonMonitored!.id);
});

Deno.test("mock getKpi counts only monitored barriers", async () => {
  const kpi = await mockAdapter.getKpi({});
  const monitoredActive =
    getWireBarriers().filter((w) =>
      isCriticalRankId(w.criticalityId) &&
      (w.isActive ?? true) && (w.deletedAt ?? null) === null
    ).length;
  assertEquals(kpi.total, monitoredActive);
});

Deno.test("mock getChartData counts only monitored barriers", async () => {
  const chart = await mockAdapter.getChartData({});
  const sum = chart.reduce(
    (acc, c) => acc + c.Conforme + c["Não Conforme"],
    0,
  );
  const monitoredActive =
    getWireBarriers().filter((w) =>
      isCriticalRankId(w.criticalityId) &&
      (w.isActive ?? true) && (w.deletedAt ?? null) === null
    ).length;
  assertEquals(sum, monitoredActive);
});
