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

Deno.test("getVocabularies (unit) carries monitored predicate and filters stub rows", async () => {
  const sqls: string[] = [];
  const stub = ((sql: string) => {
    sqls.push(sql);
    if (sql.includes("from locations loc")) {
      return [{ id: 1, code: "L1", name: "Loc", count: "2" }];
    }
    if (sql.includes("join availability_statuses disp")) {
      return [{ avail: "Disp", conf: "Conforme", crit: "A" }];
    }
    if (sql.includes("union all")) {
      return [
        { grp: "cat", id: "1", label: "Cat" },
        { grp: "typ", id: "2", label: "Typ" },
      ];
    }
    if (sql.includes("from authors")) {
      return [{ id: 1, name: "Auth" }];
    }
    return [];
  }) as unknown as typeof queryRows;

  const voc = await getVocabularies(null, stub);
  if (!sqls.some((s) => s.includes("from locations loc"))) {
    throw new Error("missing location query");
  }
  for (const sql of sqls) {
    if (sql.includes("barriers")) {
      if (!sql.includes(MONITORED_CRITICALITY_SQL)) {
        throw new Error("monitored predicate missing");
      }
    }
  }
  if (voc.locations[0]?.count !== 2) throw new Error("location count");
  if (!voc.availabilities.includes("Disp")) throw new Error("availability");
  if (!voc.criticalities.includes("A")) throw new Error("criticality");
  if (voc.categories.length !== 1) throw new Error("category");
  if (voc.typologies.length !== 1) throw new Error("typology");
  if ((voc.authors?.length ?? 0) !== 1) throw new Error("author");
});
