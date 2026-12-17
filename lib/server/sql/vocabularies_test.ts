// Vocabularies SQL integration test: monitoring surfaces only criticality A/ESO barriers.
import { getVocabularies } from "./vocabularies.ts";

import { assertEquals } from "jsr:@std/assert@^1";

import { queryRows } from "../db.ts";
import { MONITORED_CRITICALITY_SQL } from "./where.ts";

Deno.test("getVocabularies counts only monitored-criticality barriers", async () => {
  if (!Deno.env.get("DATABASE_URL")) {
    console.log("skip: DATABASE_URL unset - needs a real Postgres");
    return;
  }
  const voc = await getVocabularies();
  const rows = await queryRows<{ id: number; count: number }>(
    "select loc.id as id, count(b.id)::int as count from locations loc left join barriers b on b.location_id = loc.id and b.deleted_at is null and " +
      MONITORED_CRITICALITY_SQL + " group by loc.id",
  );
  for (const row of rows) {
    const found = voc.locations.find((l) => l.id === row.id);
    assertEquals(found?.count ?? 0, row.count);
  }
});

Deno.test("getVocabularies criticalities only include monitored ranks", async () => {
  if (!Deno.env.get("DATABASE_URL")) {
    console.log("skip: DATABASE_URL unset - needs a real Postgres");
    return;
  }
  const voc = await getVocabularies();
  const rows = await queryRows<{ label: string }>(
    "select distinct cl.label from barriers b join criticality_levels cl on cl.id = b.criticality_id where b.deleted_at is null and " +
      MONITORED_CRITICALITY_SQL,
  );
  const expected = rows.map((r) => r.label).sort();
  assertEquals(voc.criticalities.slice().sort(), expected);
});
