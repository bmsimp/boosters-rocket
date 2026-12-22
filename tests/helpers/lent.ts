import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { lentItem, lentLoan, lentPiece, setting } from "@/lib/db/schema";
import { PARTS_SETTING, partsInUse } from "@/lib/settings/parts";
import { clubToday } from "@/lib/settings/club";
import type { LentOwner, LentSort, LentState } from "@/lib/lent/rules";
import { daysAfter } from "@/lib/volunteer/clock";
import { seedStaff } from "./db";
import { studentRecord } from "./volunteer";

/** Lending on or off, the other parts left as they were (src/lib/settings/parts.ts). A test's club starts with it off. */
export async function lending(on: boolean): Promise<void> {
  const value = { ...(await partsInUse()), lending: on };
  await db.insert(setting).values({ key: PARTS_SETTING, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
}

/** One item with these numbers. Answers with the item's id and each piece's, by its number. */
export async function seedLentItem(name: string, numbers: string[], o: { sort?: LentSort; belongsTo?: LentOwner; size?: string; staffNote?: string; state?: LentState } = {}): Promise<{ itemId: string; pieces: Record<string, string> }> {
  const [i] = await db.insert(lentItem).values({ name, sort: o.sort ?? "uniform", belongsTo: o.belongsTo ?? "club" }).returning({ id: lentItem.id });
  const made = numbers.length === 0 ? [] : await db.insert(lentPiece).values(numbers.map((number) => ({ itemId: i!.id, number, size: o.size ?? null, staffNote: o.staffNote ?? null, state: o.state ?? "ready" })))
    .returning({ id: lentPiece.id, number: lentPiece.number });
  return { itemId: i!.id, pieces: Object.fromEntries(made.map((p) => [p.number, p.id])) };
}

/** A piece lent to a student, by their customer's id, due back `backInDays` after the club's today (none when left out). */
export async function seedLoan(pieceId: string, studentQboId: string, by: string, o: { backInDays?: number } = {}): Promise<string> {
  const today = await clubToday();
  const [l] = await db.insert(lentLoan).values({ pieceId, studentId: await studentRecord(studentQboId), lentOn: daysAfter(today, -30), lentBy: by,
    backBy: o.backInDays === undefined ? null : daysAfter(today, o.backInDays) }).returning({ id: lentLoan.id });
  return l!.id;
}
export async function endLoan(loanId: string, by: string): Promise<void> {
  await db.update(lentLoan).set({ endedOn: await clubToday(), endedHow: "returned", endedBy: by }).where(eq(lentLoan.id, loanId));
}

/** This family's part of what the club lends in seedTwoFamilies(). */
export type FamilyLent = { pieceId: string; loanId: string; markers: string[]; staffOnly: string[] };

/**
 * Something lent to each family's first student (tests/helpers/parent.ts), of an item only that family has, with a note
 * for staff on its piece, and lending on, so a parent page that shows lent things draws them. The item's name is its family's marker; the note no parent page may show.
 */
export async function seedTwoFamilyLent(a: { studentQboId: string }, b: { studentQboId: string }): Promise<{ a: FamilyLent; b: FamilyLent }> {
  await lending(true);
  const staff = await seedStaff({ email: "uniform.keeper@club.example", name: "Una Uniformkeeper" });
  const one = async (name: string, note: string, studentQboId: string): Promise<FamilyLent> => {
    const { pieces } = await seedLentItem(name, ["114"], { staffNote: note });
    const pieceId = pieces["114"]!, loanId = await seedLoan(pieceId, studentQboId, staff.id, { backInDays: 20 });
    return { pieceId, loanId, markers: [name, pieceId, loanId], staffOnly: [note] };
  };
  return { a: await one("Quillfeather plume QA91", "left cuff mended QA92", a.studentQboId), b: await one("Wrenhallow mellophone QB93", "third valve sticks QB94", b.studentQboId) };
}
