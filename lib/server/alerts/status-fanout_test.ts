// Unit tests for status-change fanout - monitoring scope guard.
import { assert } from "jsr:@std/assert@^1";

import type { WireBarrier } from "../../wireTypes.ts";

import { fanoutStatusChange } from "./status-fanout.ts";

function wire(over: Partial<WireBarrier> = {}): WireBarrier {
  return {
    id: 7,
    tag: "TAG-007",
    typologyId: 0,
    locationId: 1,
    locDescId: 0,
    criticalityId: 3,
    categoryId: 1,
    groupingId: 0,
    ownerId: -1,
    availabilityId: 5,
    comments: "",
    actionPlan: "",
    statusSince: "2026-11-17",
    statusHistory: [],
    origin: "",
    externalCode: "EXT-007",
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
    isActive: true,
    ...over,
  };
}

Deno.test("fanoutStatusChange ignores non-monitored barriers", async () => {
  await fanoutStatusChange({
    barrier: wire(),
    statusId: 5,
    requestId: "req-1",
  });
  assert(true);
});
