// Staff only: the club's fundraisers, the credit given from them, and what is taken back
// (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, sections 2 and 4; docs/agents/fundraising.md). It
// reads every family's credit (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). Every write is one
// transaction with its audit rows, a row for each family, under the one lock order (./setting.ts), and works its sums
// out again: what the page showed comes back as a stamp, and anything else is refused.
import "server-only";
import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/log";
import { formatMoney } from "@/lib/cents";
import { db, type Tx } from "@/lib/db/client";
import { family, fundraiser, fundraisingCredit, student } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { isCalendarDate } from "@/lib/seasons/progress";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { typedCents } from "@/lib/seasons/setup";
import { candidatesFor, loadSeasonFamilies, type SeasonSubject } from "@/lib/seasons/subjects";
import { clubToday } from "@/lib/settings/club";
import { FUNDRAISER_NAME_MAX, MAX_RAISED_CENTS, SHARE_KINDS, evenSplit, typedCredit, type ShareKind } from "./rules";
import { CHANGED, CREDIT_PERMISSION, GONE, lockFamilies, lockRecords, lockToWrite, refuse, stampOf, type Done, type Op, type Refused } from "./setting";
import { creditBalances } from "./standings";

type Row = typeof fundraiser.$inferSelect;
type CreditRow = typeof fundraisingCredit.$inferSelect;
/** A fundraiser as the list shows it: `givenCents` is what was given and not taken back. */
export type FundraiserRow = { id: string; name: string; heldOn: string; raisedCents: number; givenCents: number };

const givenSum = sql<number>`coalesce(sum(${fundraisingCredit.cents} - ${fundraisingCredit.takenBackCents}), 0)::int`;

/** Every fundraiser, the newest first. */
export async function listFundraisers(): Promise<FundraiserRow[]> {
  return db.select({ id: fundraiser.id, name: fundraiser.name, heldOn: fundraiser.heldOn, raisedCents: fundraiser.raisedCents, givenCents: givenSum })
    .from(fundraiser).leftJoin(fundraisingCredit, eq(fundraisingCredit.fundraiserId, fundraiser.id))
    .groupBy(fundraiser.id).orderBy(desc(fundraiser.heldOn), desc(fundraiser.createdAt), asc(fundraiser.id));
}

/** Every family with credit left, by name. One made inactive keeps its balance, and is marked. */
export async function familyBalances(): Promise<{ id: AppFamilyId; name: string; active: boolean; cents: number }[]> {
  const balances = await creditBalances(null);
  if (balances.size === 0) return [];
  const rows = await db.select({ id: family.id, name: family.name, active: family.active }).from(family).where(inArray(family.id, [...balances.keys()]));
  return rows.map((f) => ({ id: f.id, name: recordNameWords(f.name, "family"), active: f.active, cents: balances.get(f.id)! }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (String(a.id) < String(b.id) ? -1 : 1));
}

/* ---- Adding and changing a fundraiser ---- */

export type FundraiserFields = { name: string; heldOn: string; raised: string };

async function checked(f: FundraiserFields): Promise<{ ok: true; name: string; heldOn: string; raisedCents: number } | Refused> {
  const name = f.name.trim().replace(/\s+/g, " "), raisedCents = typedCents(f.raised), errors: string[] = [];
  if (name === "") errors.push("Give the fundraiser a name, such as Car wash.");
  if (name.length > FUNDRAISER_NAME_MAX) errors.push(`The name is too long (${FUNDRAISER_NAME_MAX} characters at most).`);
  if (!isCalendarDate(f.heldOn)) errors.push("Enter the date as a day on the calendar.");
  else if (f.heldOn > (await clubToday())) errors.push("The date can't be in the future.");
  if (raisedCents === null || raisedCents > MAX_RAISED_CENTS) errors.push("Enter the total raised in dollars and cents, such as 4200 or 4,200.00, up to $1,000,000.");
  return errors.length > 0 ? refuse(...errors) : { ok: true, name, heldOn: f.heldOn, raisedCents: raisedCents! };
}
const facts = (r: Pick<Row, "name" | "heldOn" | "raisedCents">) => ({ name: r.name, heldOn: r.heldOn, raisedCents: r.raisedCents });

export async function addFundraiser(fields: FundraiserFields, o: Op): Promise<Done<{ id: string }>> {
  const f = await checked(fields);
  if (!f.ok) return f;
  return db.transaction(async (tx) => {
    const no = await lockToWrite(tx, "give");
    if (no) return no;
    const [r] = await tx.insert(fundraiser).values({ ...facts(f), way: "equal", addedBy: o.actor.id! }).returning();
    await writeAudit({ actor: o.actor, action: "fundraising.fundraiser.added", permission: CREDIT_PERMISSION, targetType: "fundraiser", targetId: r!.id, after: facts(r!), ip: o.ip }, tx);
    return { ok: true as const, id: r!.id };
  });
}

/** Changes a fundraiser's name, date or total, never to less than was given. `stamp`: what the page showed (fundraiserStamp()). */
export async function changeFundraiser(id: string, fields: FundraiserFields, stamp: string, o: Op): Promise<Done> {
  const f = await checked(fields);
  if (!f.ok) return f;
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(fundraiser).where(eq(fundraiser.id, id)).for("update");
    if (!r) return refuse(GONE);
    if (fundraiserStamp(r) !== stamp) return refuse(CHANGED);
    const given = givenFrom(await creditsOf(r.id, tx));
    if (f.raisedCents < given) return refuse(`${formatMoney(given)} of it was given to families, so the total can't be less than that.`);
    if (r.name === f.name && r.heldOn === f.heldOn && r.raisedCents === f.raisedCents) return { ok: true as const };
    await tx.update(fundraiser).set({ ...facts(f), updatedAt: new Date() }).where(eq(fundraiser.id, r.id));
    await writeAudit({ actor: o.actor, action: "fundraising.fundraiser.changed", permission: CREDIT_PERMISSION, targetType: "fundraiser", targetId: r.id, before: facts(r), after: facts(f), ip: o.ip }, tx);
    return { ok: true as const };
  });
}

/** What the change form began from. */
export const fundraiserStamp = (r: Pick<Row, "id" | "name" | "heldOn" | "raisedCents">): string => stampOf(["fundraiser", r.id, r.name, r.heldOn, r.raisedCents]);

/* ---- One fundraiser, and who has a share of it ---- */

const creditsOf = (fundraiserId: string, tx?: Tx): Promise<CreditRow[]> =>
  (tx ?? db).select().from(fundraisingCredit).where(eq(fundraisingCredit.fundraiserId, fundraiserId)).orderBy(asc(fundraisingCredit.createdAt), asc(fundraisingCredit.id));
const isLive = (c: CreditRow) => c.takenBackCents < c.cents;
const givenFrom = (credits: readonly CreditRow[]) => credits.reduce((n, c) => n + c.cents - c.takenBackCents, 0);

/** How what was given was given: equal shares with who they are for and how much each, or an amount for each family. */
export type GivenAs = { way: "equal"; kind: ShareKind; shareCents: number } | { way: "family" };
/** Fixed while any of a fundraiser's credit is live. Null when none is: it then follows the club's setting. */
function givenAs(r: Pick<Row, "way">, credits: readonly CreditRow[]): GivenAs | null {
  const c = credits.find(isLive);
  if (!c) return null;
  return r.way === "family" ? { way: "family" } : { way: "equal", kind: c.studentId === null ? "family" : "student", shareCents: c.cents };
}
/** Why it can't be given the way that was pressed: some of it was given already. */
const alreadyGiven = (r: Row, given: GivenAs) => refuse(`${given.way === "equal" ? "Shares of" : "Credits from"} ${r.name} were already given. Reload the page.`);

/** Those with no live credit from it: every active family or student, each counted once whoever's family a student is in now. */
function without(kind: ShareKind, credits: readonly CreditRow[], everyone: readonly SeasonSubject[]): SeasonSubject[] {
  const has = new Set(credits.filter(isLive).map((c) => String(kind === "family" ? c.familyId : c.studentId)));
  return everyone.filter((s) => !has.has(String(s.id)));
}

/** What a page offering a split showed: the total, and everyone it counts. */
const splitStamp = (r: Row, kind: ShareKind, everyone: readonly SeasonSubject[], tag: string) =>
  stampOf(["split", tag, r.id, r.name, r.raisedCents, kind, everyone.map((s) => [String(s.id), String(s.familyId)])]);
/** What a row offering the same share showed: who for, and how much. */
const sameStamp = (r: Row, who: SeasonSubject, shareCents: number, tag: string) => stampOf(["same", tag, r.id, String(who.id), String(who.familyId), shareCents]);
/** What a page of amounts showed: the total, every credit given, and the families with none. */
const creditsStamp = (r: Row, credits: readonly CreditRow[], left: readonly SeasonSubject[], tag: string) =>
  stampOf(["credits", tag, r.id, r.name, r.raisedCents, credits.map((c) => [c.id, c.cents, c.takenBackCents]), left.map((s) => String(s.id))]);
/** What a credit's row showed: how much was taken back already, and how much of it hasn't been used. */
const takeStamp = (c: Pick<CreditRow, "id" | "takenBackCents">, unusedCents: number) => stampOf(["take", c.id, c.takenBackCents, unusedCents]);

export type CreditShown = {
  id: string;
  /** Who the credit was counted for, and whose balance it is in. */
  name: string; familyName: string; active: boolean;
  cents: number; takenBackCents: number;
  /** What can still be taken back: never more than the family has left. 0 for none. */
  unusedCents: number; stamp: string;
};
export type FundraiserPage = FundraiserRow & {
  stamp: string;
  /** Null until something is given. */
  given: GivenAs | null;
  /** Its live credits by family and name; those taken back in full are only on record. */
  credits: CreditShown[];
  /**
   * Active families or students with none yet, once something was given: each can have the same share while a whole one
   * is left. By family, the families who can still be given a credit, with no stamp: Give credits has its own.
   */
  without: { id: string; name: string; familyName: string; stamp: string }[];
};

export async function loadFundraiser(id: string): Promise<FundraiserPage | null> {
  const [r] = await db.select().from(fundraiser).where(eq(fundraiser.id, id));
  if (!r) return null;
  const tag = await currentRosterTag(), credits = await creditsOf(r.id), given = givenAs(r, credits), live = credits.filter(isLive);
  const kind = given?.way === "equal" ? given.kind : "family", shareCents = given?.way === "equal" ? given.shareCents : null;
  const familyIds = [...new Set(live.map((c) => c.familyId))], studentIds = live.flatMap((c) => c.studentId ?? []);
  const [families, students, balances, everyone] = await Promise.all([
    familyIds.length ? db.select({ id: family.id, name: family.name, active: family.active }).from(family).where(inArray(family.id, familyIds)) : [],
    studentIds.length ? db.select({ id: student.id, name: student.name }).from(student).where(inArray(student.id, studentIds)) : [],
    creditBalances(familyIds), given ? loadSeasonFamilies().then((f) => candidatesFor(kind, f)) : [],
  ]);
  const familyOf = new Map(families.map((f) => [f.id, f])), studentOf = new Map(students.map((s) => [s.id, s.name]));
  const givenCents = givenFrom(credits);
  return {
    id: r.id, name: r.name, heldOn: r.heldOn, raisedCents: r.raisedCents, givenCents, stamp: fundraiserStamp(r), given,
    credits: live.map((c) => {
      const f = familyOf.get(c.familyId)!, familyName = recordNameWords(f.name, "family");
      const unusedCents = Math.min(c.cents - c.takenBackCents, balances.get(c.familyId) ?? 0);
      return { id: c.id, name: c.studentId === null ? familyName : recordNameWords(studentOf.get(c.studentId) ?? null, "student"), familyName, active: f.active,
        cents: c.cents, takenBackCents: c.takenBackCents, unusedCents, stamp: takeStamp(c, unusedCents) };
    }).sort((a, b) => a.familyName.localeCompare(b.familyName, "en", { sensitivity: "base" }) || a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.id < b.id ? -1 : 1)),
    without: given ? without(kind, credits, everyone).map((s) => ({ id: String(s.id), name: s.name, familyName: s.familyName, stamp: shareCents === null ? "" : sameStamp(r, s, shareCents, tag) })) : [],
  };
}

export type GivePage = {
  id: string; name: string; raisedCents: number;
  /** For each way to count: how many get a share, in how many families, and the even split. */
  splits: Record<ShareKind, { count: number; families: number; evenCents: number; stamp: string }>;
};

/** What the Give shares page shows; null when there is no such fundraiser, or something was given from it already. */
export async function loadGivePage(id: string): Promise<GivePage | null> {
  const [r] = await db.select().from(fundraiser).where(eq(fundraiser.id, id));
  if (!r || givenAs(r, await creditsOf(r.id))) return null;
  const tag = await currentRosterTag(), families = await loadSeasonFamilies();
  const split = (kind: ShareKind) => {
    const everyone = candidatesFor(kind, families);
    return { count: everyone.length, families: new Set(everyone.map((s) => String(s.familyId))).size, evenCents: evenSplit(r.raisedCents, everyone.length), stamp: splitStamp(r, kind, everyone, tag) };
  };
  return { id: r.id, name: r.name, raisedCents: r.raisedCents, splits: Object.fromEntries(SHARE_KINDS.map((k) => [k, split(k)])) as GivePage["splits"] };
}

export type CreditsPage = {
  id: string; name: string; raisedCents: number; givenCents: number;
  /** Active families with no credit from it, by name. `students`: only beside a name another family has too, to tell them apart. */
  families: { id: string; name: string; students: string }[];
  stamp: string;
};

/** What the Give credits page shows (By family); null when there is no such fundraiser, it was given as equal shares, or every family has a credit from it. */
export async function loadCreditsPage(id: string): Promise<CreditsPage | null> {
  const [r] = await db.select().from(fundraiser).where(eq(fundraiser.id, id));
  if (!r) return null;
  const credits = await creditsOf(r.id), given = givenAs(r, credits);
  if (given?.way === "equal") return null;
  const tag = await currentRosterTag(), all = await loadSeasonFamilies(), left = without("family", credits, candidatesFor("family", all));
  if (given && left.length === 0) return null;
  const same = (name: string) => name.trim().toLowerCase(), names = new Map<string, number>();
  for (const f of all) names.set(same(f.name), (names.get(same(f.name)) ?? 0) + 1);
  const studentsOf = new Map(all.map((f) => [String(f.id), f.students.map((s) => s.name).join(", ")]));
  return { id: r.id, name: r.name, raisedCents: r.raisedCents, givenCents: givenFrom(credits), stamp: creditsStamp(r, credits, left, tag),
    families: left.map((s) => ({ id: String(s.id), name: s.name, students: names.get(same(s.name))! > 1 ? studentsOf.get(String(s.id)) ?? "" : "" })) };
}

/**
 * Writes one share for each of these, and a row in the audit log for each family. Their families are locked already. The
 * way is written with it: one whose credits by family were all taken back may now be given as shares.
 */
async function giveTo(tx: Tx, r: Row, kind: ShareKind, who: readonly SeasonSubject[], shareCents: number, o: Op): Promise<void> {
  if (r.way !== "equal") await tx.update(fundraiser).set({ way: "equal" }).where(eq(fundraiser.id, r.id));
  await tx.insert(fundraisingCredit).values(who.map((s) => ({ fundraiserId: r.id, familyId: s.familyId, studentId: s.kind === "student" ? s.id : null, cents: shareCents, givenBy: o.actor.id! })));
  for (const [familyId, theirs] of byFamily(who)) {
    await writeAudit({ actor: o.actor, action: "fundraising.credit.given", permission: CREDIT_PERMISSION, targetType: "family", targetId: familyId, ip: o.ip,
      after: { fundraiserId: r.id, fundraiser: r.name, cents: shareCents * theirs.length, shareCents, ...(kind === "student" ? { studentIds: theirs.map((s) => String(s.id)) } : {}) } }, tx);
  }
}
function byFamily(who: readonly SeasonSubject[]): Map<string, SeasonSubject[]> {
  const out = new Map<string, SeasonSubject[]>();
  for (const s of who) out.set(String(s.familyId), [...(out.get(String(s.familyId)) ?? []), s]);
  return out;
}

/**
 * Gives every active family, or every active student, the same share (Equal shares). Everyone counts, whoever took part;
 * the share may be less than an even split and never more, and the rest stays with the club. Two presses at once are
 * taken in turn, and the second finds the shares given.
 */
export async function giveShares(id: string, kind: ShareKind, share: string, stamp: string, o: Op): Promise<Done<{ count: number; cents: number }>> {
  const shareCents = typedCents(share);
  return db.transaction(async (tx) => {
    const no = await lockToWrite(tx, "equal");
    if (no) return no;
    const [r] = await tx.select().from(fundraiser).where(eq(fundraiser.id, id)).for("update");
    if (!r) return refuse(GONE);
    const given = givenAs(r, await creditsOf(r.id, tx));
    if (given) return alreadyGiven(r, given);
    const everyone = candidatesFor(kind, await loadSeasonFamilies()), evenCents = evenSplit(r.raisedCents, everyone.length);
    if (splitStamp(r, kind, everyone, await currentRosterTag(tx)) !== stamp) return refuse(CHANGED);
    if (evenCents === 0) return refuse(everyone.length === 0 ? "There is nobody to give a share to." : "That is less than a cent each, so there is nothing to give.");
    if (shareCents === null) return refuse("Enter the share in dollars and cents, such as 100 or 100.00.");
    if (shareCents > evenCents) return refuse(`An even split is ${formatMoney(evenCents)}, so a share can't be more than that.`);
    await lockFamilies(tx, everyone.map((s) => s.familyId));
    await giveTo(tx, r, kind, everyone, shareCents, o);
    return { ok: true as const, count: everyone.length, cents: shareCents * everyone.length };
  });
}

/** One family's amount as it was typed; an empty one gives nothing. */
export type TypedCredit = { familyId: string; amount: string };

/**
 * Gives each family the amount typed for it (By family), all of them or none. What was typed is added up again under the
 * lock on the fundraiser, with what was given before, and is never more than was raised; the rest stays with the club. A
 * family has one live credit from a fundraiser, so only those with none are taken, and two presses at once are taken in
 * turn: the second finds the credits given.
 */
export async function giveCredits(id: string, typed: readonly TypedCredit[], stamp: string, o: Op): Promise<Done<{ count: number; cents: number }>> {
  return db.transaction(async (tx) => {
    const no = await lockToWrite(tx, "family");
    if (no) return no;
    const [r] = await tx.select().from(fundraiser).where(eq(fundraiser.id, id)).for("update");
    if (!r) return refuse(GONE);
    const credits = await creditsOf(r.id, tx), given = givenAs(r, credits);
    if (given?.way === "equal") return alreadyGiven(r, given);
    const left = without("family", credits, candidatesFor("family", await loadSeasonFamilies()));
    if (creditsStamp(r, credits, left, await currentRosterTag(tx)) !== stamp) return refuse(CHANGED);
    const open = new Map(left.map((s) => [String(s.id), s])), seen = new Set<string>(), wrong: string[] = [], giving: { to: SeasonSubject; cents: number }[] = [];
    for (const t of typed) {
      const to = open.get(t.familyId);
      if (!to || seen.has(t.familyId)) return refuse(CHANGED);
      seen.add(t.familyId);
      const cents = typedCredit(t.amount);
      if (cents === null) wrong.push(`Enter ${to.name}'s credit in dollars and cents, such as 100 or 100.00.`);
      else if (cents > 0) giving.push({ to, cents });
    }
    if (wrong.length > 0) return refuse(...wrong);
    if (giving.length === 0) return refuse("Enter a credit for at least one family.");
    const total = giving.reduce((n, g) => n + g.cents, 0), leftCents = r.raisedCents - givenFrom(credits);
    if (total > leftCents) return refuse(`These credits come to ${formatMoney(total)}, and only ${formatMoney(leftCents)} of ${r.name} is left to give.`);
    await lockFamilies(tx, giving.map((g) => g.to.familyId));
    if (r.way !== "family") await tx.update(fundraiser).set({ way: "family" }).where(eq(fundraiser.id, r.id));
    await tx.insert(fundraisingCredit).values(giving.map((g) => ({ fundraiserId: r.id, familyId: g.to.familyId, cents: g.cents, givenBy: o.actor.id! })));
    for (const g of giving) {
      await writeAudit({ actor: o.actor, action: "fundraising.credit.given", permission: CREDIT_PERMISSION, targetType: "family", targetId: String(g.to.familyId), ip: o.ip,
        after: { fundraiserId: r.id, fundraiser: r.name, way: "family", cents: g.cents } }, tx);
    }
    return { ok: true as const, count: giving.length, cents: total };
  });
}

/** Gives someone without one the share everyone else had, while the fundraiser has a whole share left, whichever way the club gives now. */
export async function giveSameShare(id: string, who: string, stamp: string, o: Op): Promise<Done<{ name: string; cents: number }>> {
  return db.transaction(async (tx) => {
    const no = await lockToWrite(tx, "give");
    if (no) return no;
    const [r] = await tx.select().from(fundraiser).where(eq(fundraiser.id, id)).for("update");
    if (!r) return refuse(GONE);
    const credits = await creditsOf(r.id, tx), given = givenAs(r, credits);
    if (given?.way !== "equal") return refuse(CHANGED);
    const s = without(given.kind, credits, candidatesFor(given.kind, await loadSeasonFamilies())).find((x) => String(x.id) === who);
    if (!s || sameStamp(r, s, given.shareCents, await currentRosterTag(tx)) !== stamp) return refuse(CHANGED);
    const left = r.raisedCents - givenFrom(credits);
    if (left < given.shareCents) return refuse(`Only ${formatMoney(left)} of ${r.name} is left, which is less than a share.`);
    await lockFamilies(tx, [s.familyId]);
    await giveTo(tx, r, given.kind, [s], given.shareCents, o);
    return { ok: true as const, name: s.name, cents: given.shareCents };
  });
}

/**
 * Returns to the club what hasn't been used of one credit: the smaller of that credit and what its family has left, so
 * a balance never goes below zero. One taken back in full may be given again. It works whatever the club tracks now.
 */
export async function takeBack(creditId: string, stamp: string, o: Op): Promise<Done<{ cents: number }>> {
  return db.transaction(async (tx) => {
    await lockRecords(tx);
    const [found] = await tx.select({ fundraiserId: fundraisingCredit.fundraiserId, familyId: fundraisingCredit.familyId }).from(fundraisingCredit).where(eq(fundraisingCredit.id, creditId));
    if (!found) return refuse(GONE);
    const [r] = await tx.select().from(fundraiser).where(eq(fundraiser.id, found.fundraiserId)).for("update");
    await lockFamilies(tx, [found.familyId]);
    const [c] = await tx.select().from(fundraisingCredit).where(eq(fundraisingCredit.id, creditId)).for("update");
    const cents = Math.min(c!.cents - c!.takenBackCents, (await creditBalances([c!.familyId], tx)).get(c!.familyId) ?? 0);
    if (takeStamp(c!, cents) !== stamp) return refuse(CHANGED);
    if (cents === 0) return refuse("All of this credit has been used, so there is nothing to take back.");
    const now = new Date(), takenBackCents = c!.takenBackCents + cents;
    await tx.update(fundraisingCredit).set({ takenBackCents, takenBackAt: now, takenBackBy: o.actor.id! }).where(eq(fundraisingCredit.id, c!.id));
    await writeAudit({ actor: o.actor, action: "fundraising.credit.taken_back", permission: CREDIT_PERMISSION, targetType: "family", targetId: String(c!.familyId), ip: o.ip,
      before: { creditId: c!.id, cents: c!.cents, takenBackCents: c!.takenBackCents },
      after: { fundraiserId: r!.id, fundraiser: r!.name, cents, takenBackCents, ...(c!.studentId ? { studentId: String(c!.studentId) } : {}) } }, tx);
    return { ok: true as const, cents };
  });
}
