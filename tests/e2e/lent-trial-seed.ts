import type postgres from "postgres";

/**
 * Hand out's phone trial (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 10): 20 made-up students in a
 * group of their own, Trial band, and 25 pieces each of three items, to lend against a paper list. scripts/seed-e2e.ts
 * adds them on a pull request's preview alone, so no other spec's counts change; tests/e2e/lent-hand-out.spec.ts adds
 * them for itself and takes them away. The families have no guardians: nobody can sign in, and nothing is sent.
 */
/** The preview's database (docker-compose.preview.yml). */
export const PREVIEW_DATABASE = "booster_preview_test";

const FAMILIES: Record<string, [string, string]> = {
  Abbott: ["Nora", "Felix"], Castellanos: ["Marisol", "Mateo"], Dunmore: ["Ivy", "Jasper"], Eze: ["Chidi", "Adaeze"], Fairweather: ["Hazel", "Miles"],
  Ishikawa: ["Ren", "Hana"], Lindqvist: ["Elsa", "Nils"], Novak: ["Lena", "Tomas"], Whitlock: ["Maya", "Theo"], Zamora: ["Lucía", "Diego"],
};
export const TRIAL = { group: "Trial band", items: { jacket: "Concert jacket", pants: "Bib pants", shako: "Shako" } } as const;
const first = { jacket: 201, pants: 301, shako: 1 }, PIECES = 25;

/** The paper list: who comes to the door, in order, and the three numbers each is handed. */
export const TRIAL_LIST = [0, 1].flatMap((of) => Object.entries(FAMILIES).map(([family, two]) => `${two[of]} ${family}`))
  .map((_, i, all) => all[(i * 7) % all.length]!)
  .map((student, i) => ({ student, jacket: first.jacket + ((i * 7) % PIECES), pants: first.pants + ((i * 11) % PIECES), shako: first.shako + ((i * 3) % PIECES) }));

export async function storeLentTrial(sql: postgres.Sql | postgres.TransactionSql): Promise<{ groupId: string; itemIds: string[]; drop: (sql: postgres.Sql) => Promise<void> }> {
  const familyIds: string[] = [], studentIds: string[] = [], itemIds: string[] = [];
  const [group] = await sql`INSERT INTO club_group (name) VALUES (${TRIAL.group}) RETURNING id`, groupId = group!.id as string;
  for (const [name, students] of Object.entries(FAMILIES)) {
    const [f] = await sql`INSERT INTO family (name, active) VALUES (${`${name} Family`}, true) RETURNING id`;
    familyIds.push(f!.id as string);
    for (const s of students) {
      const [made] = await sql`INSERT INTO student (name, active, family_id) VALUES (${`${s} ${name}`}, true, ${f!.id as string}) RETURNING id`;
      studentIds.push(made!.id as string);
      await sql`INSERT INTO club_group_member (group_id, student_id) VALUES (${groupId}, ${made!.id as string})`;
    }
  }
  for (const key of ["jacket", "pants", "shako"] as const) {
    const [i] = await sql`INSERT INTO lent_item (name, sort, belongs_to) VALUES (${TRIAL.items[key]}, 'uniform', 'club') RETURNING id`;
    itemIds.push(i!.id as string);
    await sql`INSERT INTO lent_piece (item_id, number, size) SELECT ${i!.id as string}, n::text, case when n % 3 = 0 then 'S' when n % 3 = 1 then 'M' else 'L' end FROM generate_series(${first[key]}::int, ${first[key] + PIECES - 1}::int) n`;
  }
  return { groupId, itemIds, drop: async (db) => {
    await db`DELETE FROM lent_loan WHERE student_id IN ${db(studentIds)}`;
    await db`DELETE FROM lent_piece WHERE item_id IN ${db(itemIds)}`;
    await db`DELETE FROM lent_item WHERE id IN ${db(itemIds)}`;
    await db`DELETE FROM club_group_member WHERE group_id = ${groupId}`;
    await db`DELETE FROM club_group WHERE id = ${groupId}`;
    await db`DELETE FROM student WHERE id IN ${db(studentIds)}`;
    await db`DELETE FROM family WHERE id IN ${db(familyIds)}`;
  } };
}
