// SQL WHERE/ORDER helpers - whitelist sorting and filter building for barriers.
// This is why it exists: keeps client-controlled sort/search from becoming SQL
// by centralizing the fixed column map and bound-arg WHERE construction.
import { CRITICALITY_A, CRITICALITY_ESO } from "../fracttal/barrier-rules.ts";

import type { BarriersQuery } from "../../wireTypes.ts";

// Maps frontend SortableColumn values (lib/types.ts) to fixed SQL.
// Never derive this from user input.
export const SORTABLE: Record<string, string> = {
  id: "b.id",
  tag: "b.tag",
  location: "loc.code",
  // Label sorts mirror the client dashboard, which only has resolved
  // strings. Reference joins live in mappers.ts (LIST_JOIN/HISTORY_JOIN).
  typology: "coalesce(ref_typ.label, '')",
  criticality: "coalesce(ref_crit.label, '')",
  category: "coalesce(ref_cat.label, '')",
  owner: "coalesce(ref_own.label, '')",
  availability: "coalesce(ref_av.label, '')",
  compliance:
    "(case when effective_availability_id(b.availability_id, b.has_contingency) in (0, 1, 2, 3) then 'Conforme' else 'Não Conforme' end)",
  contingency: "coalesce(cont.contingency_tag, '')",
  statusSince: "b.status_since",
};

// Resolves client sortCol/sortDir to a whitelisted ORDER BY fragment.
export function resolveOrderBy(sortCol?: string, sortDir?: string): string {
  const col = SORTABLE[sortCol ?? "id"] ?? SORTABLE.id;
  const dir = sortDir === "desc" ? "desc" : "asc";
  // Safe: both parts come from fixed strings above and a two-value check.
  return `${col} ${dir}`;
}

// Escapes LIKE wildcards so search text matches literally, not as a pattern.
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Monitored-criticality gate: only ESO (0) and A (1) ranks count in monitoring.
// Shared fragment; downstream queries append it with barriers aliased as b.
export const MONITORED_CRITICALITY_SQL = "b.criticality_id in (0, 1)";

// Builds WHERE text plus bound args. Placeholders are numbered from $1.
export function buildWhere(
  q: BarriersQuery,
): { text: string; args: unknown[] } {
  const conds: string[] = [];
  const args: unknown[] = [];
  const push = (text: string, value: unknown) => {
    args.push(value);
    conds.push(`${text}$${args.length}`);
  };
  // Monitored criticality is unconditional for every row scope (active/inactive/deleted/all).
  conds.push(`and ${MONITORED_CRITICALITY_SQL}`);
  if (q.locationId !== undefined && q.locationId !== 0) {
    push("and b.location_id = ", q.locationId);
  }
  // SECURITY: station access scope. Server-enforced allow-list; client
  // filters can only narrow further, never widen.
  if (q.allowedLocationIds !== undefined && q.allowedLocationIds !== null) {
    if (q.allowedLocationIds.length === 0) {
      conds.push("and false");
    } else {
      args.push(q.allowedLocationIds);
      conds.push(`and b.location_id = any($${args.length})`);
    }
  }
  const availIds = Array.isArray(q.availabilityId)
    ? q.availabilityId
    : q.availabilityId !== undefined
    ? [q.availabilityId]
    : [];
  if (availIds.length) {
    // Effective availability (docs/STATUSES.md display overlay): a stored
    // Degradado/Indisponível with Há Contingência?=Sim reads as its
    // contingenciado state, so the filter matches display, not just the
    // stored id. Mirrors effectiveAvailabilityId() in barrier-rules.
    args.push(availIds);
    conds.push(
      `and effective_availability_id(b.availability_id, b.has_contingency) = any($${args.length})`,
    );
  }
  const compIds = Array.isArray(q.complianceId)
    ? q.complianceId
    : q.complianceId !== undefined
    ? [q.complianceId]
    : [];
  if (compIds.length) {
    // Compliance derives from the effective availability (2/3 count as
    // compliant, like isCompliant), not from the stored compliance_id which
    // still reflects the base id until the next materializing write.
    const compSet = new Set(compIds);
    const hasCompliant = compSet.has(0);
    const hasNonCompliant = compSet.has(1);
    const otherIds = compIds.filter((x) => x !== 0 && x !== 1);
    const effAvail =
      `effective_availability_id(b.availability_id, b.has_contingency)`;
    const branches: string[] = [];
    if (hasCompliant) branches.push(`${effAvail} in (0, 1, 2, 3)`);
    if (hasNonCompliant) branches.push(`${effAvail} in (4, 5)`);
    if (otherIds.length) {
      args.push(otherIds);
      branches.push(`b.compliance_id = any($${args.length})`);
    }
    if (branches.length === 1) {
      conds.push(`and ${branches[0]}`);
    } else if (branches.length > 1) {
      conds.push(`and (${branches.join(" or ")})`);
    }
  }
  const catIds = Array.isArray(q.categoryId)
    ? q.categoryId
    : q.categoryId !== undefined
    ? [q.categoryId]
    : [];
  if (catIds.length) {
    args.push(catIds);
    conds.push(`and b.category_id = any($${args.length})`);
  }
  const typoIds = Array.isArray(q.typologyId)
    ? q.typologyId
    : q.typologyId !== undefined
    ? [q.typologyId]
    : [];
  if (typoIds.length) {
    args.push(typoIds);
    conds.push(`and b.typology_id = any($${args.length})`);
  }
  const critIds = Array.isArray(q.criticalityId)
    ? q.criticalityId
    : q.criticalityId !== undefined
    ? [q.criticalityId]
    : [];
  if (critIds.length) {
    args.push(critIds);
    conds.push(`and b.criticality_id = any($${args.length})`);
  }
  // Row whitelist (export selection). Passed as one array parameter so an
  // 18k-row selection costs a single bind instead of 18k placeholders.
  if (q.ids && q.ids.length > 0) {
    args.push(q.ids);
    conds.push(`and b.id = any($${args.length})`);
  }
  if (q.hasActionPlan === true) {
    conds.push("and b.action_plan is not null and b.action_plan <> ''");
  } else if (q.hasActionPlan === false) {
    conds.push("and (b.action_plan is null or b.action_plan = '')");
  }
  // Rank gate: critical tiers only (ESO/A). Absent means every rank, so old
  // clients without the toggle keep the unfiltered behavior.
  if (q.criticalOnly === true) {
    args.push(CRITICALITY_ESO, CRITICALITY_A);
    const a = args.length - 1;
    const b = args.length;
    conds.push(`and b.criticality_id in ($${a}, $${b})`);
  }
  if (q.query) {
    const lit = `%${escapeLike(q.query)}%`;
    args.push(lit, lit, lit);
    const a = args.length - 2;
    const b = args.length - 1;
    const c = args.length;
    // Match the client dashboard: tag, location code, and category label.
    conds.push(
      `and (b.tag ilike $${a} escape '\\' or loc.code ilike $${b} escape '\\' or exists (` +
        `select 1 from categories sc where sc.id = b.category_id and sc.label ilike $${c} escape '\\'))`,
    );
  }
  // Date bounds are inclusive YYYY-MM-DD on the date column. The explicit
  // ::date cast keeps text-typed bound params comparing as dates (not text),
  // so same-day Desde/Até ranges include that day instead of missing by
  // collation/timezone coercion.
  if (q.since) {
    args.push(q.since);
    conds.push(`and b.status_since >= $${args.length}::date`);
  }
  if (q.until) {
    args.push(q.until);
    conds.push(`and b.status_since <= $${args.length}::date`);
  }
  // Row visibility scope (admin Situacao filter). Default hides both
  // disabled and soft-deleted rows; each scope keeps the clause first so
  // every barrier query inherits it without callers remembering it.
  // includeDeleted stays as a legacy alias for deleted-only callers.
  const scope = resolveRowScope(q);
  const scopeText = scope === "deleted"
    ? "where b.deleted_at is not null"
    : scope === "inactive"
    ? "where b.deleted_at is null and not coalesce(b.is_active, true)"
    : scope === "all"
    ? "where true"
    : "where b.deleted_at is null and coalesce(b.is_active, true)";
  return {
    text: `${scopeText}${conds.length > 0 ? ` ${conds.join(" ")}` : ""}`,
    args,
  };
}

// resolveRowScope: canonical scope for a query. rowScope wins; legacy
// includeDeleted maps to deleted; absent means active.
export function resolveRowScope(q: BarriersQuery): string {
  if (q.rowScope !== undefined) return q.rowScope;
  if (q.includeDeleted === true) return "deleted";
  return "active";
}
