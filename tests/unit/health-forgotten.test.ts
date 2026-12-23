import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Two tripwires around students' health details (docs/agents/student-health.md).
 *
 * A write that makes a student inactive, or moves one to another family, deletes their health details in the same
 * transaction. This finds each such write under src/ and fails for one that isn't followed by the delete.
 *
 * And the modules that open them are imported by the files named here alone, so no mail, push, calendar, export, search,
 * plugin or other page can come to hold one without this list changing.
 */
const src = readdirSync("src", { recursive: true }).map((f) => `src/${String(f).replaceAll("\\", "/")}`).filter((f) => /\.tsx?$/.test(f)).sort();
const read = (f: string) => readFileSync(path.resolve(f), "utf8");

/** Spreads of an update's `set` that hold neither `active` nor `familyId`, each with what they are. */
const HARMLESS = [/\.\.\.columnsOf\(/, /\.\.\.set, contactVersion/, /active: true/, /accountingLeftUnlinkedAt|signinHeldAt/, /^\s*\{ \.\.\.hold, updatedAt/];

function forgotten(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/\.update\((student|family)\)\s*\.set\((\{[^;]*?\})\)/g)) {
    const [, table, set] = m;
    if (!/\bactive\b|\bfamilyId\b|\.\.\./.test(set!) || HARMLESS.some((h) => h.test(set!))) continue;
    // Up to the end of the block the write is in, generously: the delete follows at once, or the family's own update does.
    const after = source.slice(m.index, m.index + 900);
    if (!/\b(deleteHealthOf|deleteHealthOfFamily|followMovedStudent|afterStudentMoved)\(/.test(after)) out.push(`line ${source.slice(0, m.index).split("\n").length}: ${table} ${set}`);
  }
  if (/UPDATE\s+"?(student|family)"?\s+SET/i.test(source)) out.push("an update in SQL, which this test can't read");
  return out;
}

describe("a student made inactive or moved", () => {
  it("loses their health details in the write that does it", () => {
    const missed = src.flatMap((f) => forgotten(read(f)).map((x) => `${f} ${x}`));
    expect(missed, `Call deleteHealthOf() or deleteHealthOfFamily() (src/lib/student-health/delete.ts) after:\n${missed.join("\n")}`).toEqual([]);
  });

  it("is found by the scan: the writes known today, and one that forgets", () => {
    const all = src.filter((f) => /\.update\(student\)\.set\(\{ (active: false|familyId|\.\.\.next)/.test(read(f)));
    expect(all).toEqual(["src/lib/families/by-hand.ts", "src/plugins/quickbooks/links/roster-import.ts", "src/plugins/quickbooks/writes/writes.ts"]);
    expect(forgotten("await tx.update(student).set({ active: false, updatedAt: now }).where(x); done();")).toHaveLength(1);
    expect(forgotten("await tx.update(student).set({ familyId: to.id }).where(x);")).toHaveLength(1);
    expect(forgotten("await tx.update(student).set({ name }).where(x);")).toEqual([]);
  });
});

describe("the screens that make a student inactive or move one", () => {
  it("each hand their form the line that says the health details are deleted", () => {
    const forms = src.filter((f) => f.endsWith(".tsx")).flatMap((f) => [...read(f).matchAll(/<(DeactivateForm|MoveForm|FamilyInactiveForm)\b/g)].map((m) => {
      const s = read(f), end = s.indexOf("act=", m.index); // the note comes before it: a slice past the form would read the next one's
      return { at: `${f}: ${m[1]}`, says: s.slice(m.index, end).includes("<HealthNote") };
    }));
    expect(forms.length).toBeGreaterThanOrEqual(8);
    expect(forms.filter((f) => !f.says).map((f) => f.at)).toEqual([]);
  });
});

describe("the screens that make a student or a family inactive", () => {
  it("each say first what they still have of the club's (docs/agents/lent-items.md), Accounting links' take included", () => {
    const forms = src.filter((f) => f.endsWith(".tsx")).flatMap((f) => [...read(f).matchAll(/<(DeactivateForm|FamilyInactiveForm)\b/g)].map((m) => {
      const s = read(f), end = s.indexOf("act=", m.index); // the note comes before it: a slice past the form would read the next one's
      return { at: `${f}: ${m[1]}`, says: s.slice(m.index, end).includes("<LentNote") };
    }));
    expect(forms.length).toBeGreaterThanOrEqual(6);
    expect(forms.filter((f) => !f.says).map((f) => f.at)).toEqual([]);
    expect(read("src/plugins/quickbooks/links/links-page.tsx")).toContain('take?.field === "inactive" && <LentNote');
  });
});

/** Who may import the modules that open a student's details. Adding a file here is a decision named in a brief. */
const OPENERS: Record<string, string[]> = {
  "student-health/seal": ["src/lib/student-health/job.ts", "src/lib/student-health/my-health.ts", "src/lib/student-health/staff.ts"],
  "student-health/my-health": ["src/app/(parent)/family-boxes.tsx", "src/app/(parent)/family/health/[studentId]/actions.ts", "src/app/(parent)/family/health/[studentId]/health-editor.tsx",
    "src/app/(parent)/family/health/[studentId]/page.tsx", "src/app/(parent)/family/page.tsx", "src/app/(parent)/page.tsx"],
  "student-health/staff": ["src/app/staff/(app)/student-health/[studentId]/page.tsx", "src/app/staff/(app)/student-health/page.tsx", "src/lib/student-health/sheets.ts"],
  "student-health/sheets": ["src/app/staff/(app)/student-health-home.ts", "src/app/staff/(app)/student-health/actions.ts", "src/app/staff/(app)/student-health/page.tsx",
    "src/app/staff/(app)/student-health/sheet-forms.tsx", "src/app/staff/(app)/student-health/sheets/[sheetId]/page.tsx"],
};

describe("the modules that open health details", () => {
  it.each(Object.entries(OPENERS))("%s is imported by its own pages alone", (module, allowed) => {
    const name = module.split("/")[1]!;
    const importers = src.filter((f) => {
      const s = read(f);
      return new RegExp(`from "@/lib/${module}"|import\\("@/lib/${module}"\\)`).test(s) || (f.startsWith("src/lib/student-health/") && new RegExp(`from "\\./${name}"`).test(s));
    });
    expect(importers).toEqual([...allowed].sort());
  });

  it("the table is read by nothing outside src/lib/student-health but the schema and the clean-up's list", () => {
    expect(src.filter((f) => !f.startsWith("src/lib/student-health/") && /\bstudentHealth\b/.test(read(f)))).toEqual(["src/lib/db/schema.ts"]);
  });
});
