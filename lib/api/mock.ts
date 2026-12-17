// Mock API adapter - deterministic in-memory BarriersApi for demo and tests.
// This is why it exists: filters operate on raw WireBarrier[] using numeric
// ids, exactly like a real SQL WHERE clause would, then resolves only the
// final page to domain objects.
import {
  computeChartData,
  computeKpi as computeKpiLocal,
  countScopeRows,
} from "../utils.ts";

import type { BarriersQuery, WireBarrier } from "../wireTypes.ts";

import { fromLocationId, isCriticalRankId } from "../enums.ts";

import { resolveBarriers } from "../resolve.ts";

import type { BarriersApi } from "./types.ts";

import { getWireBarriers } from "../data.ts";

const COMPLIANT_STATUS_IDS = new Set([0, 1, 2, 3]); // available, out-of-service, contingency, degraded-contingency

// Effective availability (display overlay): Degradado/Indisponível with
// Há Contingência?=Sim reads as its contingenciado state. Mirrors
// effectiveAvailabilityId() in barrier-rules and the SQL CASE in buildWhere.
function effectiveAvailabilityId(
  baseId: number,
  hasContingency: string,
): number {
  const flag = (hasContingency ?? "").trim().toLowerCase();
  if (flag !== "sim") return baseId;
  if (baseId === 4) return 3;
  if (baseId === 5) return 2;
  return baseId;
}

// Derives compliance id (0 compliant / 1 non-compliant) from availability id.
function wireComplianceId(w: WireBarrier): number {
  const eff = effectiveAvailabilityId(w.availabilityId, w.hasContingency);
  return COMPLIANT_STATUS_IDS.has(eff) ? 0 : 1; // 0=compliant 1=non-compliant
}

// Checks a wire barrier against numeric query filters (mock WHERE clause).
function matchesQuery(w: WireBarrier, q: BarriersQuery): boolean {
  // Row visibility scope mirrors buildWhere: default active hides disabled
  // and soft-deleted rows; absent flags read as active/live.
  const scope = q.rowScope ??
    (q.includeDeleted === true ? "deleted" : "active");
  const deleted = w.deletedAt ?? null;
  const active = w.isActive ?? true;
  // Monitoring scope: only ESO/A (critical) barriers participate in any
  // monitoring surface (list, ids, export, KPI, chart). Non-critical rows
  // stay stored/imported but are excluded here, mirroring buildWhere's
  // unconditional MONITORED_CRITICALITY_SQL gate.
  if (!isCriticalRankId(w.criticalityId)) return false;
  if (scope === "deleted" && deleted === null) return false;
  if (scope === "inactive" && (deleted !== null || active !== false)) {
    return false;
  }
  if (scope === "active" && (deleted !== null || active !== true)) return false;
  const inFilter = (
    qval: number | number[] | undefined,
    actual: number,
  ): boolean => {
    if (qval === undefined) return true;
    const ids = Array.isArray(qval) ? qval : [qval];
    return ids.includes(actual);
  };
  if (
    q.locationId !== undefined && q.locationId !== 0 &&
    w.locationId !== q.locationId
  ) return false;
  const effAvail = effectiveAvailabilityId(w.availabilityId, w.hasContingency);
  if (!inFilter(q.availabilityId, effAvail)) return false;
  if (q.complianceId !== undefined) {
    const compIds = Array.isArray(q.complianceId)
      ? q.complianceId
      : [q.complianceId];
    if (!compIds.includes(wireComplianceId(w))) return false;
  }
  if (!inFilter(q.categoryId, w.categoryId)) return false;
  if (!inFilter(q.typologyId, w.typologyId)) return false;
  if (!inFilter(q.criticalityId, w.criticalityId)) return false;
  if (q.criticalOnly === true && !isCriticalRankId(w.criticalityId)) {
    return false;
  }
  if (q.hasActionPlan !== undefined) {
    const has = w.actionPlan.trim() !== "";
    if (has !== q.hasActionPlan) return false;
  }
  if (q.query) {
    const s = q.query.toLowerCase();
    const locCode = fromLocationId(w.locationId).toLowerCase();
    if (!(w.tag.toLowerCase().includes(s) || locCode.includes(s))) return false;
  }
  // ISO dates compare lexicographically; statusSince is YYYY-MM-DD.
  if (q.since && w.statusSince < q.since) return false;
  if (q.until && w.statusSince > q.until) return false;
  return true;
}

// Sorts wire barriers in-memory by SortableColumn and direction.
function sortWire(
  items: WireBarrier[],
  sortCol: string,
  sortDir: "asc" | "desc",
): WireBarrier[] {
  const dir = sortDir === "asc" ? 1 : -1;
  const sorted = [...items].sort((a, b) => {
    switch (sortCol) {
      case "id":
        return (a.id - b.id) * dir;
      case "tag":
        return a.tag.localeCompare(b.tag, "pt-BR") * dir;
      case "location":
        return fromLocationId(a.locationId).localeCompare(
          fromLocationId(b.locationId),
          "pt-BR",
        ) * dir;
      case "typology":
        return (a.typologyId - b.typologyId) * dir;
      case "criticality":
        return (a.criticalityId - b.criticalityId) * dir;
      case "category":
        return (a.categoryId - b.categoryId) * dir;
      case "owner":
        return (a.ownerId - b.ownerId) * dir;
      case "availability":
        return (a.availabilityId - b.availabilityId) * dir;
      case "compliance":
        return (wireComplianceId(a) -
          wireComplianceId(b)) * dir;
      case "contingency":
        return (a.contingency ?? a.contingencyTag ?? "").localeCompare(
          b.contingency ?? b.contingencyTag ?? "",
          "pt-BR",
        ) * dir;
      case "statusSince":
        return a.statusSince.localeCompare(b.statusSince) * dir;
      default:
        return 0;
    }
  });
  return sorted;
}

export const mockAdapter: BarriersApi = {
  // Mock getBarriers: filters, sorts, paginates, resolves page to domain.
  getBarriers(query, opts) {
    opts?.signal?.throwIfAborted();
    const all = getWireBarriers().filter((w) => matchesQuery(w, query));
    const total = all.length;
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const sorted = sortWire(all, query.sortCol ?? "id", query.sortDir ?? "asc");
    const pageItems = sorted.slice((page - 1) * pageSize, page * pageSize);
    return Promise.resolve({
      items: resolveBarriers(pageItems),
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  },

  // Mock getAllBarriers: filters/sorts all matches for export/KPI use.
  getAllBarriers(query, opts) {
    opts?.signal?.throwIfAborted();
    const all = getWireBarriers().filter((w) => matchesQuery(w, query));
    const sorted = sortWire(all, query.sortCol ?? "id", query.sortDir ?? "asc");
    return Promise.resolve(resolveBarriers(sorted));
  },

  // Mock getBarrierIds: id-only walk over the same match (no row copies).
  getBarrierIds(query, opts) {
    opts?.signal?.throwIfAborted();
    const all = getWireBarriers().filter((w) => matchesQuery(w, query));
    const sorted = sortWire(all, query.sortCol ?? "id", query.sortDir ?? "asc");
    return Promise.resolve(sorted.map((w) => w.id));
  },

  // Mock getBarrierById: finds wire row by id, resolves to domain.
  getBarrierById(id, opts) {
    opts?.signal?.throwIfAborted();
    const w = getWireBarriers().find((b) => b.id === id);
    return Promise.resolve(w ? resolveBarriers([w])[0] : null);
  },

  // Mock getKpi: filters by the full query and computes local KPI snapshot.
  // Scope counts ride over the unscoped match so the admin band segments
  // always reflect the whole filter subset (mock rows are role-seeded, so
  // non-admin sets simply count zero hidden rows).
  getKpi(query, opts) {
    opts?.signal?.throwIfAborted();
    const scoped = getWireBarriers().filter((w) => matchesQuery(w, query));
    const unscoped = getWireBarriers().filter((w) =>
      matchesQuery(w, { ...query, rowScope: "all" })
    );
    return Promise.resolve({
      ...computeKpiLocal(resolveBarriers(scoped)),
      ...countScopeRows(resolveBarriers(unscoped)),
      syncedAt: new Date().toISOString(),
    });
  },

  // Mock getChartData: filters by the full query and computes local rows.
  getChartData(query, opts) {
    opts?.signal?.throwIfAborted();
    const all = getWireBarriers().filter((w) => matchesQuery(w, query));
    return Promise.resolve(computeChartData(resolveBarriers(all)));
  },
};
