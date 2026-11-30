// The Health page's line about the portal's calls to QuickBooks (docs/agents/quickbooks-writes.md, "The count of
// calls"): an estimate of the reads Intuit meters, from the saved counts alone. Never a bill, a price or a warning: the
// allowance is shared by every club on the Intuit app, and one portal can't know how much of it is used.
import { and, eq, gte, inArray, min, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { qboCallCount, type QboCallKind, type QboCallReason } from "@/lib/db/schema";
import type { HealthLine } from "@/lib/health/report";

/** The kinds Intuit meters, when production answers one with a 2xx: every read; a customer, invoice or item write is free. */
export const METERED_KINDS = ["query", "record", "company_info", "preferences", "cdc", "batch", "other_read"] as const satisfies readonly QboCallKind[];

/** How many full UTC days the estimate covers once that many have been counted. */
export const ESTIMATE_DAYS = 30;
const TOP_REASONS = 3;

/** Each reason as the line names it, after "mostly for": alone or in a list, so each ends in its own noun and none runs into the next. */
export const REASON_WORDS: Record<QboCallReason, string> = {
  money_run: "family invoice reads", parent: "parents' pages", staff: "staff pages", roster: "roster reads",
  write_queue: "QuickBooks change checks", store_items: "store items", store_orders: "store orders", check: "portal request checks",
};

export type CallEstimate = {
  /** Whether anything was ever counted (within the 90 days the counts are kept), in either environment. */
  counted: boolean;
  /** How many full UTC days the figure below covers, at most ESTIMATE_DAYS: the first day counted is part of a day, and so is today. */
  days: number;
  /** Metered production reads in those days, and so far in this UTC month. */
  inDays: number; thisMonth: number;
  /** What most of them were for, the most first: of those days, or of this month while no full day has been counted. */
  reasons: QboCallReason[];
};

const DAY_MS = 86_400_000;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** The estimate as of `now`. Sandbox calls, writes, refusals and calls with no answer are never in it. */
export async function callEstimate(now: Date): Promise<CallEstimate> {
  const [first] = await db.select({ day: min(qboCallCount.day) }).from(qboCallCount);
  if (!first?.day) return { counted: false, days: 0, inDays: 0, thisMonth: 0, reasons: [] };
  const today = dayOf(now.getTime()), startOfToday = Date.parse(today), month = `${today.slice(0, 7)}-01`;
  const days = Math.min(ESTIMATE_DAYS, Math.max(0, Math.round((startOfToday - Date.parse(first.day)) / DAY_MS) - 1));
  const from = dayOf(startOfToday - days * DAY_MS);
  const rows = await db.select({ day: qboCallCount.day, reason: qboCallCount.reason, n: sql<number>`sum(${qboCallCount.count})::int` }).from(qboCallCount)
    .where(and(eq(qboCallCount.environment, "production"), eq(qboCallCount.outcome, "2xx"), inArray(qboCallCount.kind, METERED_KINDS),
      gte(qboCallCount.day, from < month ? from : month)))
    .groupBy(qboCallCount.day, qboCallCount.reason);
  const sum = (some: typeof rows) => some.reduce((n, r) => n + r.n, 0);
  const inDays = rows.filter((r) => r.day >= from && r.day < today), inMonth = rows.filter((r) => r.day >= month && r.day <= today);
  const of = new Map<QboCallReason, number>();
  for (const r of days > 0 ? inDays : inMonth) of.set(r.reason, (of.get(r.reason) ?? 0) + r.n);
  const reasons = [...of].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1)).slice(0, TOP_REASONS).map(([reason]) => reason);
  return { counted: true, days, inDays: sum(inDays), thisMonth: sum(inMonth), reasons };
}

/** A count as an estimate says it: its first two figures, so it never looks exact. */
export function aboutWords(n: number): string {
  if (n === 0) return "none";
  const step = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
  return `about ${(Math.round(n / step) * step).toLocaleString("en-US")}`;
}

const listed = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** The estimate in at most two sentences, each reason beside the figure it explains. */
export function estimateWords(e: CallEstimate): string {
  const theirs = "The portal's count is only about right, and Intuit's own count decides.";
  if (!e.counted) return `No calls to QuickBooks have been counted yet. ${theirs}`;
  const mostly = e.reasons.length ? ` (mostly for ${listed(e.reasons.map((r) => REASON_WORDS[r]))})` : "";
  // "counted this month": the counting may have begun partway through it.
  if (e.days === 0) return `Calls to read the club's real books: ${aboutWords(e.thisMonth)} counted this month${mostly}, with no full days counted yet. ${theirs}`;
  const span = e.days === ESTIMATE_DAYS ? `the last ${ESTIMATE_DAYS} full days` : e.days === 1 ? "the 1 full day counted so far" : `the ${e.days} full days counted so far`;
  return `Calls to read the club's real books: ${aboutWords(e.inDays)} in ${span}${mostly} and ${aboutWords(e.thisMonth)} counted this month. ${theirs}`;
}

/** The line, with no state word and nothing to fix: it reports, and never asks anyone to act. */
export async function callsLine(now: Date): Promise<HealthLine> {
  return { key: "quickbooks_calls", title: "Calls to QuickBooks", state: "ok", word: "", says: estimateWords(await callEstimate(now)), times: [], notes: [], fix: null };
}
