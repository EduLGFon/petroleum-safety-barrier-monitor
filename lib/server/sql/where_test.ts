// Unit tests for lib/server/sql/where.ts - safe WHERE/ORDER building.
import { assert, assertEquals, assertStrictEquals } from "jsr:@std/assert@^1";
import { buildWhere, resolveOrderBy } from "./where.ts";

Deno.test("resolveOrderBy whitelists columns, coerces direction", () => {
  assertStrictEquals(resolveOrderBy("tag", "desc"), "b.tag desc");
  assertStrictEquals(
    resolveOrderBy("contingency", "desc"),
    "coalesce(cont.contingency_tag, '') desc",
  );
  assertStrictEquals(resolveOrderBy("hacker", "desc"), "b.id desc");
  assertStrictEquals(resolveOrderBy("id", "sideways"), "b.id asc");
  assertStrictEquals(resolveOrderBy(undefined, undefined), "b.id asc");
});

Deno.test("buildWhere defaults to hiding soft-deleted rows", () => {
  const { text, args } = buildWhere({});
  assertEquals(args, []);
  assertEquals(
    text,
    "where b.deleted_at is null and coalesce(b.is_active, true) and b.criticality_id in (0, 1)",
  );
});

Deno.test("buildWhere includeDeleted flips to deleted-only", () => {
  const { text, args } = buildWhere({ includeDeleted: true });
  assertEquals(args, []);
  assertEquals(
    text,
    "where b.deleted_at is not null and b.criticality_id in (0, 1)",
  );
});

Deno.test("buildWhere includeDeleted composes with other filters", () => {
  const { text, args } = buildWhere({ includeDeleted: true, locationId: 2 });
  assertEquals(args, [2]);
  assert(text.startsWith("where b.deleted_at is not null"));
  assert(text.includes("b.location_id = $1"));
});

Deno.test("buildWhere rowScope selects visibility without args", () => {
  assertEquals(
    buildWhere({ rowScope: "active" }).text,
    "where b.deleted_at is null and coalesce(b.is_active, true) and b.criticality_id in (0, 1)",
  );
  assertEquals(
    buildWhere({ rowScope: "inactive" }).text,
    "where b.deleted_at is null and not coalesce(b.is_active, true) and b.criticality_id in (0, 1)",
  );
  assertEquals(
    buildWhere({ rowScope: "deleted" }).text,
    "where b.deleted_at is not null and b.criticality_id in (0, 1)",
  );
  assertEquals(
    buildWhere({ rowScope: "all" }).text,
    "where true and b.criticality_id in (0, 1)",
  );
});

Deno.test("buildWhere rowScope wins over legacy includeDeleted", () => {
  const { text } = buildWhere({ rowScope: "active", includeDeleted: true });
  assert(text.includes("coalesce(b.is_active, true)"));
});

Deno.test("buildWhere binds ids as numbered args", () => {
  const { text, args } = buildWhere({ locationId: 1, categoryId: 4 });
  assertEquals(args, [1, [4]]);
  assert(text.includes("b.location_id = $1"));
  assert(text.includes("b.category_id = any($2)"));
  assert(text.includes("b.deleted_at is null"));
});

Deno.test("buildWhere binds the row whitelist as one array arg", () => {
  const { text, args } = buildWhere({ locationId: 1, ids: [7, 8, 9] });
  // One bind for the whole selection: 18k ids must not become 18k placeholders.
  assertEquals(args, [1, [7, 8, 9]]);
  assert(text.includes("b.location_id = $1"));
  assert(text.includes("b.id = any($2)"), `unbalanced array bind: ${text}`);
});

Deno.test("buildWhere ignores an empty row whitelist", () => {
  const { text, args } = buildWhere({ ids: [] });
  assertEquals(args, []);
  assert(!text.includes("any("));
});

Deno.test("buildWhere escapes LIKE wildcards", () => {
  const { text, args } = buildWhere({ query: "100%_x" });
  assertEquals(args, [
    "%100\\%\\_x%",
    "%100\\%\\_x%",
    "%100\\%\\_x%",
  ]);
  assert(text.includes("escape '\\'"));
});

Deno.test("buildWhere adds ISO date bounds", () => {
  const { text, args } = buildWhere({
    since: "2026-01-01",
    until: "2026-02-01",
  });
  assertEquals(args, ["2026-01-01", "2026-02-01"]);
  assert(text.includes("b.status_since >="));
  assert(text.includes("b.status_since <="));
});

Deno.test("buildWhere always applies monitored criticality gate", () => {
  const base = buildWhere({});
  assert(base.text.includes("b.criticality_id in (0, 1)"));
  const gated = buildWhere({ criticalOnly: true });
  assertEquals(gated.args, [0, 1]);
  assert(gated.text.includes("b.criticality_id in ($1, $2)"));
  assert(gated.text.includes("b.criticality_id in (0, 1)"));
  const open = buildWhere({ criticalOnly: false });
  assertEquals(open.args, []);
  assert(open.text.includes("b.criticality_id in (0, 1)"));
});
