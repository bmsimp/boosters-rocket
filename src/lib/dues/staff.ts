// Staff only: Dues payments, every family's (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3;
// STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). One season's payments at a time, for the page and its
// download alike, and those that need a person from every season. Nothing here holds a payment's page or its reference.
import "server-only";
import { eq, inArray } from "drizzle-orm";
import { csvLine } from "@/lib/audit/csv";
import { formatMoney } from "@/lib/cents";
import { db } from "@/lib/db/client";
import { duesPaymentLine, family, requirement, seasonStep } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { listSeasons } from "@/lib/seasons/setup";
import { calendarDayIn, getClubSettings } from "@/lib/settings/club";
import { cameInShort, duesToLookAt, serviceNameOf, splitsRefund, standingsOfPayments, whenOf, type DuesStanding, type Extra } from "./looks";
import { lineWords } from "./rules";

export type DuesLineShown = { id: string; words: string; cents: number; refundedCents: number; extraCents: number };
export type DuesRow = {
  id: string; at: string; paidAt: string | null; service: string;
  /** `open`: the family's progress page is there, since the family is active. */
  family: { id: AppFamilyId; name: string; open: boolean };
  lines: DuesLineShown[]; duesCents: number; feeCents: number; totalCents: number; takenCents: number; refundedCents: number; offCents: number;
  state: { words: string; tone: "done" | "due" | "info" | "neutral" };
  needs: DuesStanding["needs"]; extra: Extra[]; extraCents: number;
  /** Whether staff may say, or say again, which lines its refund was for. */
  splits: boolean; stamp: string;
};
export type SeasonShown = { id: string; name: string; isCurrent: boolean };
export type DuesPage = { season: SeasonShown | null; others: SeasonShown[]; needsALook: DuesRow[]; payments: DuesRow[] };

/** How a payment reads in the list: "Paid on Stripe", with what was given back beside it. */
function stateOf(s: DuesStanding): DuesRow["state"] {
  const { payment: p } = s, on = serviceNameOf(p.plugin);
  if (cameInShort(p)) return { words: "Came in short", tone: "due" };
  switch (p.state) {
    case "open": return { words: "Started, not paid yet", tone: "info" };
    case "clearing": return { words: "Bank payment on its way", tone: "info" };
    case "paid": return { words: p.refundedCents > 0 ? `Paid on ${on}, ${formatMoney(p.refundedCents)} refunded` : `Paid on ${on}`, tone: "done" };
    case "refunded": return { words: `Refunded on ${on}`, tone: "neutral" };
    case "closed": return { words: "Not finished", tone: "neutral" };
  }
}

async function rowsOf(standings: readonly DuesStanding[]): Promise<DuesRow[]> {
  if (standings.length === 0) return [];
  const names = new Map((await db.select({ id: family.id, name: family.name, active: family.active }).from(family).where(inArray(family.id, [...new Set(standings.map((s) => s.payment.familyId))]))).map((f) => [String(f.id), f]));
  return standings.map((s) => {
    const { payment: p } = s, f = names.get(String(p.familyId));
    return { id: p.id, at: whenOf(p).toISOString(), paidAt: p.paidAt?.toISOString() ?? null, service: serviceNameOf(p.plugin),
      family: { id: p.familyId, name: recordNameWords(f?.name ?? null, "family"), open: f?.active ?? false },
      lines: s.lines.map((l) => ({ id: l.id, words: lineWords(l.title, l.forName), cents: l.cents, refundedCents: l.refundedCents, extraCents: s.extra.find((e) => e.lineId === l.id)?.cents ?? 0 })),
      duesCents: p.duesCents, feeCents: p.feeCents, totalCents: p.totalCents, takenCents: p.takenCents ?? 0, refundedCents: p.refundedCents, offCents: s.offCents,
      state: stateOf(s), needs: s.needs, extra: s.extra, extraCents: s.extra.reduce((n, e) => n + e.cents, 0), splits: splitsRefund(s), stamp: s.stamp };
  });
}

/** Each payment's season: its first line's, since what a family pays at once is the current season's. */
const seasonsOfPayments = () => db.select({ id: duesPaymentLine.paymentId, seasonId: seasonStep.seasonId }).from(duesPaymentLine)
  .innerJoin(requirement, eq(requirement.id, duesPaymentLine.requirementId)).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).where(eq(duesPaymentLine.position, 0));

/** One season and the others that hold a payment; the current season, or the newest, when none is asked for. Null for a season that isn't there. */
async function seasonShown(asked: string | null): Promise<{ season: SeasonShown | null; others: SeasonShown[]; ids: string[] } | null> {
  const [all, of] = await Promise.all([listSeasons(), seasonsOfPayments()]);
  const seasons = all.map(({ id, name, isCurrent }) => ({ id, name, isCurrent })), season = asked === null ? seasons.find((s) => s.isCurrent) ?? seasons[0] ?? null : seasons.find((s) => s.id === asked);
  if (season === undefined) return null;
  const held = new Set(of.map((p) => p.seasonId));
  return { season, others: seasons.filter((s) => s.id !== season?.id && held.has(s.id)), ids: of.filter((p) => p.seasonId === season?.id).map((p) => p.id) };
}

const newestFirst = (x: DuesStanding, y: DuesStanding) => whenOf(y.payment).getTime() - whenOf(x.payment).getTime() || (x.payment.id < y.payment.id ? 1 : -1);

/** Dues payments: what needs a person, from every season, and one season's payments, the newest first. Null for a season that isn't there. */
export async function duesPage(askedSeason: string | null): Promise<DuesPage | null> {
  const shown = await seasonShown(askedSeason);
  if (!shown) return null;
  const [look, list] = await Promise.all([duesToLookAt(), standingsOfPayments(shown.ids)]);
  return { season: shown.season, others: shown.others, needsALook: await rowsOf(look), payments: await rowsOf(list.sort(newestFirst)) };
}

/** How many payments need a person: the staff home's line. */
export const duesToLookAtCount = async (): Promise<number> => (await duesToLookAt()).length;

export const DUES_CSV_HEADER = ["Date", "Family", "For", "Dues", "Fee", "Total", "Refunded", "Extra", "Paid on", "State"];
const dollars = (cents: number) => (cents / 100).toFixed(2);

/** One season's payments as the download's lines, the same the page lists, each day the club's own. */
export async function duesCsv(askedSeason: string | null): Promise<{ season: SeasonShown | null; lines: string[] } | null> {
  const shown = await seasonShown(askedSeason);
  if (!shown) return null;
  const [{ timeZone }, rows] = await Promise.all([getClubSettings(), standingsOfPayments(shown.ids).then((l) => rowsOf(l.sort(newestFirst)))]);
  return { season: shown.season, lines: rows.map((r) => csvLine([calendarDayIn(timeZone, new Date(r.at)), r.family.name, r.lines.map((l) => l.words).join("; "),
    dollars(r.duesCents), dollars(r.feeCents), dollars(r.totalCents), dollars(r.refundedCents), dollars(r.extraCents), r.service, r.state.words])) };
}
