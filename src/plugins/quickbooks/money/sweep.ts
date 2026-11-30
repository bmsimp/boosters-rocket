// Staff and worker only: the worker's read of every family's invoices (step 4, Money for staff). It loads every family
// in the club, so it is never imported by parent code (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
// Families are read together where that is certain to say the same (readTogether() below, kept by keepBatchedRead()), and
// otherwise alone, through readFamilyForRun() (both in ./family-money.ts), into the same family_money rows the parent
// pages show, by the same rules: never the wrong company, strict answers, a failed read keeps the last figures.
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { familyMoney, jobRun, qboCustomer, setting, type StoredInvoice } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { pluginOn } from "@/plugins";
import { connectionView, getConnection } from "@/plugins/quickbooks/connection/connection";
import { toCents } from "@/lib/cents";
import type { AppFamilyId } from "@/lib/families/ids";
import { BATCH_CUSTOMERS, isQboId, QBO_PAGE, qboCustomerBalances, qboCustomerById, qboInvoiceOwners, qboInvoicesOfBatch, WORKER_ACTOR, type CustomerBalances, type InvoiceOwners, type QboGetOptions } from "@/plugins/quickbooks/connection/client";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { getShape } from "@/plugins/quickbooks/books/shape";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { InvoiceClaims, nextBatch, currencyIn, sameBalances, splitByFamily } from "./batch-rules";
import { BAD_TOGETHER, balanceCoversTheSame, checkOf, differencesIn, keepBatchedRead, keptAs, moneyCompany, readFamilyForRun, RELINKED, rowVersion, RUN_CALL_TIMEOUT_MS,
  type BatchedRead, type Read, type ReadOutcome } from "./family-money";
import { shownInvoices, utcDay } from "./invoices";
import { familiesCustomers, type FamilyCustomers, type MoneyRow } from "./stored";

import { MONEY_JOB, RUN_KEY } from "./run-keys";

export { MONEY_JOB, RUN_KEY };
/**
 * The gentle pace: at most one request to QuickBooks every this many milliseconds, one at a time. 150 a minute, well
 * inside Intuit's limit of 500 a minute for a company and 10 at once, and leaving room for the parents' own page loads.
 */
export const PACE_MS = 400;
/** How long one wake of the worker spends on the run before it leaves the rest for the next wake, a minute later. */
export const WAKE_BUDGET_MS = 4 * 60_000;
/** A run asked for by staff waits this long after the last one started: the limit protects QuickBooks. */
export const ASK_GAP_MS = 10 * 60_000;
const DUE_MS = 24 * 3_600_000;
const RETRY_MS = 15 * 60_000;
/** The advisory lock that makes one run at a time, in every copy of the portal. */
const RUN_LOCK = 7461003;

/**
 * A family that couldn't be read for one of these reasons is counted and passed over; anything else stops the run, to
 * carry on next time. `no_record`: a family of the roster with no family record of the app's own in the roster's
 * company, so there is no row to keep its figures in (since stage 3's slice 9c a family customer added in the books
 * has no record until staff make one from it, "Create a family from this", so this can last); QuickBooks is asked
 * nothing, and nothing is stamped. `relinked` (stage 4's slice M3b): the family was unlinked, or linked to another customer,
 * since the run listed it (readFamilyForRun()), so nothing is read or stamped for it either.
 */
const PASS_OVER = new Set(["bad_answer", "fault", "bad_id", "not_a_family", "http_400", "no_record", RELINKED]);
/**
 * Runs in a row that may stop at the same family before the next one passes it over: a family whose read always fails
 * (always too slow, say) would otherwise stop every run there, and the families after it would never be read again.
 */
export const STOPS_AT_ONE_FAMILY = 3;

/*
 * Reading families together, so that a run makes far fewer requests.
 *
 * It only prepares: nothing in it writes but a refused answer's failures, at once and with no figures, and no lock or transaction of its own is open while QuickBooks answers (the
 * run's own lock, held for the whole wake, is). Each family's part is kept, or not, by keepBatchedRead()
 * (./family-money.ts), in the run's order. Whatever isn't certain is left to readFamilyForRun(), which reads one family
 * alone as the run always has: that is the one rule everything here falls back on.
 */

/** How many customers are read between two reads of the balances: few enough that the two are seconds apart. */
const ROUND_CUSTOMERS = 1_000;
/** The fewest customers a query is cut down to when QuickBooks refuses it. Refused at fewer, the run reads one family at a time. */
const LEAST_CUSTOMERS = 10;
/** How many reads in a row may fail for another reason (no answer, a server error) before the rest of the run reads one family at a time. A query cut down for it isn't counted. */
const MOST_FAILED = 3;
/** The fewest requests the list of every invoice takes: a page, its last row again, and what comes after it. */
const LIST_REQUESTS = 3;
/**
 * The most families whose last try failed that a run reads alone for it. One or two may be what is wrong with a query;
 * more are an outage, or a connection that was down, as their page loads met it, and say nothing of any one of them.
 */
export const MOST_APART = 5;
/** How many families read together a run may read again alone because something wasn't certain, before it stops reading families together. */
export const MOST_AGAIN = 25;
/** How long a family in such an answer is read alone: QuickBooks may answer well about it alone and badly again together. */
export const ALONE_AFTER_BAD_MS = 30 * 24 * 3_600_000;
/** Time kept at the end of a wake for the second read of the balances, and for keeping what was read. A round is started only with twice that left. */
export const WAKE_RESERVE_MS = 30_000;
/** QuickBooks refused the query itself, perhaps for its length. */
const REFUSED = new Set(["http_400", "http_413", "http_414", "fault"]);

/** How reading together has gone in the run in hand, kept with its place (`money.run`) and forgotten when it ends. */
type BatchState = {
  /** How many customers a query asks about. */
  most: number;
  failed: number; again: number;
  /** Families kept from a read together: the run's other families were each read alone. */
  kept: number;
  /**
   * The families of a refused answer that the run hasn't reached, each by the portal's own id, never a QuickBooks one,
   * with the version of its row as the failure was stamped on it. While its row and link are still that (keptAs()), it
   * is counted as not read at its turn, asking nothing, even in a later wake; otherwise it is read as any other.
   */
  refused: { id: string; version: string }[];
  /** Why the rest of this run reads one family at a time (a short code), or null. The next run starts afresh. */
  off: string | null;
};
const freshBatchState = (): BatchState => ({ most: BATCH_CUSTOMERS, failed: 0, again: 0, kept: 0, refused: [], off: null });

type Listed = { familyQboId: string; familyId: AppFamilyId | null };
/** What was prepared: families up to `upTo` in the run's order. `again`: read together, but to be read alone to be certain. One not in it is read alone too. `later`: too little of this wake is left, and the next one can read these together. */
type Round = { later?: true; upTo: string; reads: Map<string, BatchedRead | "again"> };

type Ready = { familyId: AppFamilyId; familyQboId: string; family: FamilyCustomers; customers: number; row: MoneyRow; version: string; lastFailed: boolean };

/**
 * Which of these families may be read together now, each with what the portal holds for it. Not one with no record, no
 * customer, or a customer that isn't linked to it any more, nor an id that is never sent: its own read says so. Not one
 * with no stored row, which would have nothing to show that it was written since: its first read is always alone. And
 * not one in an answer refused in the last 30 days (`read_alone_until`), however it has been read since: whatever is
 * wrong with it can't spoil the others' read again, nor theirs its. `lastFailed`: its last try failed (MOST_APART).
 */
async function readyOf(families: readonly Listed[]): Promise<Ready[]> {
  const withRecord = families.filter((f): f is { familyQboId: string; familyId: AppFamilyId } => f.familyId !== null);
  if (withRecord.length === 0) return [];
  const ids = withRecord.map((f) => f.familyQboId);
  const stored = await db.select({ row: familyMoney, version: rowVersion }).from(familyMoney).where(inArray(familyMoney.familyId, withRecord.map((f) => f.familyId)));
  const [links, customersOf] = await Promise.all([linksOfCustomers({ families: ids, students: [] }), familiesCustomers(ids)]);
  const rows = new Map(stored.map((s) => [s.row.familyId, s]));
  return withRecord.flatMap(({ familyId, familyQboId }) => {
    const held = rows.get(familyId), family = customersOf.get(familyQboId);
    if (!held || !family || links.familyOfCustomer.get(familyQboId) !== familyId || ![...family.customers.keys()].every(isQboId)) return [];
    const { row } = held;
    if (row.readAloneUntil && row.readAloneUntil.getTime() > Date.now()) return [];
    const lastFailed = row.failedAt !== null && (row.readAt === null || row.failedAt >= row.readAt);
    return [{ familyId, familyQboId, family, customers: family.customers.size, row, version: held.version, lastFailed }];
  });
}

/** What is kept of one family's invoices until its turn, and not the records themselves: what it is shown, and every id that came. */
type Answered = { shown: ReturnType<typeof shownInvoices>; customerOf: Map<string, string> };

/**
 * One family's figures from its own invoices and the balances read before and after them, or `again` when they don't
 * make the two reads the portal has always made one after the other:
 * - a balance that isn't there, can't be read, or isn't the same both times: something was paid, billed or changed
 *   while the families were read, so the invoices may be from before it and the balance from after;
 * - a customer with no currency where others have one;
 * - a stored invoice that isn't in the answer: one is never taken as gone on the word of a query for many families;
 * - any invoice in the answer, or in the company's own list for its customers (qboInvoiceOwners()), that isn't in both
 *   for the same customer, shown or not: one never stored, paid already, changes no balance, and without it a payment
 *   reads "No invoice yet"; one the list gives another customer may be another family's; and an old one nobody is shown
 *   still decides a title (stockMessages()).
 *
 * An amount that can't be read is the family's own read's to judge, as it always was. The list is known to hold every
 * invoice of the round's answers by now (prepare()).
 * - other differences between balances and invoices than the ones on record, or none where there were some. Both ways
 *   a fresh read of the family decides.
 */
function figuresOf(f: Ready, comparable: boolean, realmId: string, { shown, customerOf }: Answered,
  balances: { before: Map<string, CustomerBalances>; after: Map<string, CustomerBalances>; currencies: boolean }, owners: InvoiceOwners): Read | "again" {
  if (!shown) return "again";
  const checks = [];
  for (const [customerQboId, name] of f.family.customers) {
    const balance = balances.before.get(customerQboId);
    if (!sameBalances(balance, balances.after.get(customerQboId)) || (balances.currencies && currencyIn(balance) === undefined)) return "again";
    const check = checkOf(customerQboId, name, balance, shown.invoices);
    if (check === null) return "again";
    if (check !== "other_currency") checks.push(check);
  }
  if ([...customerOf].some(([id, customer]) => !owners.invoicesOf.get(customer)?.has(id))) return "again";
  for (const customer of f.family.customers.keys()) for (const id of owners.invoicesOf.get(customer) ?? []) if (!customerOf.has(id)) return "again";
  const balanceWithJobsCents = comparable ? toCents(balances.before.get(f.familyQboId)?.BalanceWithJobs) : null;
  if (comparable && balanceWithJobsCents === null) return "again";
  const stored = f.row.realmId === realmId ? f.row : null;
  if ((stored?.invoices ?? []).some((i: StoredInvoice) => f.family.customers.has(i.customerQboId) && !customerOf.has(i.qboId))) return "again";
  const figures = { ...shown, balanceWithJobsCents };
  if (differencesIn(figures, checks) !== differencesIn(stored ?? { totalCents: null, currency: null, balanceWithJobsCents: null }, stored?.customerChecks ?? null)) return "again";
  return { ok: true, realmId, ...figures, checks };
}

/** Prepares the run's next families, a round at a time. `state` is the run's own, changed as it goes; `save` saves it with the run's place. */
function readTogether(o: { pace: () => Promise<void>; deadline: number; state: BatchState; listPages: { last: number }; save: () => Promise<unknown> }) {
  const { state } = o;
  let tried = false; // the balances query has been compared with a read by id, this wake
  let made = false; // a round has been read, this wake
  const isRefused = (f: Listed) => f.familyId !== null && state.refused.some((r) => r.id === String(f.familyId));
  const none = (upTo: string): Round => ({ upTo, reads: new Map() });
  const claims = new InvoiceClaims(); // every row of every page this wake, refused, cut short and dropped ones too
  /** Thrown inside a round when QuickBooks' answers don't agree: prepare() ends reading together for it. */
  class Distrusted extends Error { constructor(readonly code: string) { super(code); } }
  const changed = new Set<string>(); // families of a refused answer whose row was written since they were asked about: read alone

  const failed = (e: unknown) => {
    const code = e instanceof QboError ? e.code.slice(0, 40) : "unexpected";
    // A refusal counts twice: one may be a one-time error, and two in a row are the query's. Others may pass.
    state.failed += REFUSED.has(code) ? 2 : 1;
    if (state.failed >= MOST_FAILED) state.off = code;
  };

  /**
   * One round, and the one way out of it. However it ended (kept, refused, failed or out of time), what QuickBooks said
   * in it is looked at here: answers that don't agree prove nothing, so nothing of the round is kept and the rest of the
   * run, its later wakes too, reads one family at a time. That is saved before anything else is asked, so that neither a
   * crash nor the round's own end can forget it.
   */
  return async function prepare(ahead: readonly Listed[]): Promise<Round> {
    let round: Round, code: string | null = null;
    try { round = await attempt(ahead); } catch (e) {
      if (!(e instanceof Distrusted)) throw e;
      code = e.code;
    }
    code ??= claims.contradicted ? "answers_differ" : null;
    if (code === null) return round!;
    state.off = code;
    await o.save();
    return none(ahead.at(-1)!.familyQboId);
  };

  async function attempt(ahead: readonly Listed[]): Promise<Round> {
    const last = ahead.at(-1)!.familyQboId;
    // After a failure, the next family with its own turn still to come is read alone: one refused above is only counted.
    const one = () => none((ahead.find((f) => !isRefused(f)) ?? ahead.at(-1)!).familyQboId);
    const left = o.deadline - Date.now();
    const soon = left <= 2 * WAKE_RESERVE_MS;
    if (state.off !== null || (soon && !made)) return none(last);
    const realmId = await moneyCompany();
    if (realmId === null) return one(); // its own read says why
    const ready = (await readyOf(ahead)).filter((f) => !isRefused(f) && !changed.has(f.familyQboId));
    const outage = ready.filter((f) => f.lastFailed).length > MOST_APART;
    const all = ready.filter((f) => outage || !f.lastFailed);
    const plan = nextBatch(all, ROUND_CUSTOMERS);
    const whole = plan.length === all.length ? last : plan.at(-1)!.familyQboId; // everything up to here has been looked at
    let batches = 0;
    for (let rest = plan; rest.length > 0; batches++) rest = rest.slice(nextBatch(rest, state.most).length);
    // The balances of the whole company are read twice, and its list of invoices once, whoever they belong to: worth it
    // only where it is fewer requests. How many the list takes is known from the last one.
    const [active] = await db.select({ n: count() }).from(qboCustomer).where(eq(qboCustomer.active, true));
    const pages = Math.floor((active?.n ?? 0) / (QBO_PAGE - 1)) + 1;
    if (2 * pages + o.listPages.last + batches + (tried ? 0 : 1) >= plan.reduce((sum, f) => sum + 1 + f.customers, 0)) {
      // A list that once took many requests is given one fewer each run, so that it is looked at again in time.
      o.listPages.last = Math.max(LIST_REQUESTS, o.listPages.last - 1);
      return none(whole);
    }
    if (soon) return { ...none(whole), later: true };

    const get: QboGetOptions = {
      reason: "money_run", timeoutMs: RUN_CALL_TIMEOUT_MS, retry: true, realmId, signal: AbortSignal.timeout(left),
      // Looked at again before every request, a second page and a second try included: never the wrong company, and
      // nothing once QuickBooks is disconnected or turned off.
      pace: async () => {
        await o.pace();
        if ((await moneyCompany()) !== realmId) throw new QboError("A different QuickBooks company is connected.", "other_company");
      },
    };
    const answers: { ready: Ready[]; askedAt: Date; split: Map<string, Answered> }[] = [];
    let upTo = ahead[0]!.familyQboId, broke = false;
    try {
      const wanted = new Set(plan.flatMap((f) => [...f.family.customers.keys()]));
      const started = Date.now();
      let before = await qboCustomerBalances(wanted, get);
      // Time for the list and the second read of the balances, twice what the first read's pace says, and for the query in hand when it runs out.
      const reserve = Math.max(WAKE_RESERVE_MS, 2 * ((Date.now() - started) / pages) * (pages + o.listPages.last) + RUN_CALL_TIMEOUT_MS);
      if (!tried) {
        // Once a wake, one customer is read by id too: the query must give what that read gives, currency included (a
        // field the query never answers looks like one the company doesn't use). One with something to compare, if any.
        const held = [...before];
        const [id] = held.find(([, c]) => toCents(c.BalanceWithJobs) !== toCents(c.Balance)) ?? held.find(([, c]) => toCents(c.Balance) !== 0) ?? held[0] ?? [];
        const agrees = async () => id !== undefined && sameBalances(before.get(id), await qboCustomerById(id, get));
        if (!(await agrees())) {
          // It may have been paid or billed between the two: both are read once more, and the newer balances are the ones used.
          if (id !== undefined) before = await qboCustomerBalances(wanted, get);
          if (!(await agrees())) throw new Distrusted("balances_differ");
        }
        tried = true;
      }
      for (let rest = plan; rest.length > 0 && Date.now() < o.deadline - reserve;) {
        const batch = nextBatch(rest, state.most);
        // What the portal holds for them, looked at just before they are asked about: the families' rows first.
        const ready = await readyOf(batch);
        // One family alone is read by its own read: it gains nothing here, and a refused answer would be about it only.
        if (ready.length > 1) {
          const askedAt = new Date();
          let rows: unknown[];
          try {
            rows = await qboInvoicesOfBatch([...new Set(ready.flatMap((f) => [...f.family.customers.keys()]))], get, claims.add);
          } catch (e) {
            if (claims.contradicted) throw new Distrusted("answers_differ"); // in the pages that came: nothing more is asked
            if (!(e instanceof QboError)) throw e;
            if (REFUSED.has(e.code)) {
              // Too long a query, or a form QuickBooks doesn't take: fewer at once, and then none, for the rest of this run.
              state.most = Math.floor(state.most / 2);
              if (state.most >= LEAST_CUSTOMERS) continue;
              state.off = e.code;
              break;
            }
            // No answer, or none that could be read: nobody's failure yet. A long query may be why, so the next is shorter.
            if ((e.code === "timeout" || e.code === "bad_answer" || /^http_5/.test(e.code)) && state.most > LEAST_CUSTOMERS && Date.now() < o.deadline) {
              state.most = Math.max(LEAST_CUSTOMERS, Math.floor(state.most / 2));
            } else failed(e);
            if (Date.now() >= o.deadline) return one();
            broke = true;
            break;
          }
          const theirs = splitByFamily(rows, new Map(ready.map((f) => [f.familyQboId, f.family.customers.keys()])));
          const split = theirs && new Map(ready.map((f): [string, Answered] => {
            const own = theirs.get(f.familyQboId)!;
            return [f.familyQboId, { shown: shownInvoices(own, f.family.customers, utcDay(askedAt)), customerOf: new Map(own.map((r) => [String(r.Id), String((r.CustomerRef as { value: string }).value)])) }];
          }));
          if (split) answers.push({ ready, askedAt, split });
          else {
            // Nobody's answer: each family's failure is stamped now, and saved to be counted at its turn, so neither the
            // round being dropped nor the end of the wake can lose it. After a stop the stamp is what is left: the next
            // run counts from its own start, and reads those families alone. That the rest of this run is read alone is
            // saved before any of it, so a crash part way can't leave the families not yet stamped to be read together.
            state.off = "bad_answer";
            await o.save();
            for (const f of ready) {
              const stamped = await balanceCoversTheSame(f.familyQboId, f.family).then((comparable) => keepBatchedRead({ familyId: f.familyId, familyQboId: f.familyQboId,
                realmId, version: f.version, family: f.family, comparable, askedAt, checkedAt: askedAt, read: { ok: false, code: BAD_TOGETHER }, aloneUntil: new Date(Date.now() + ALONE_AFTER_BAD_MS) })).catch(() => "changed" as const);
              if (stamped === "changed") changed.add(f.familyQboId);
              else {
                state.refused.push({ id: String(f.familyId), version: stamped.version });
                await o.save();
              }
            }
            throw new Distrusted("bad_answer");
          }
          if (claims.contradicted) throw new Distrusted("answers_differ"); // each sound alone, and not together
        }
        rest = rest.slice(batch.length);
        upTo = rest.length > 0 ? batch.at(-1)!.familyQboId : whole;
        if (state.off !== null) break;
      }
      // Too little time for even one query and what must follow it: the next wake has its whole time, once this one has read a round.
      if (answers.length === 0 && !broke && state.off === null && Date.now() >= o.deadline - reserve) return made ? { ...none(whole), later: true } : none(last);
      if (answers.length === 0) return broke ? one() : none(upTo);

      // After the invoices, so that every one that could be missing from them is there, and before the balances are read again.
      const owners = await qboInvoiceOwners(wanted, get, claims.add);
      o.listPages.last = owners.pages;
      if (claims.contradicted) throw new Distrusted("answers_differ");
      // An invoice any page this wake has shown, an earlier list's included, that this list lacks: the list isn't all
      // there (or the invoice was deleted since), so it proves nothing for any family, now or in a later round. Looked
      // at before any family is, so that nothing about one can hide it.
      if ([...claims.customerOf.keys()].some((id) => !owners.listed.has(id))) throw new Distrusted("list_short");
      const after = await qboCustomerBalances(wanted, get);
      const checkedAt = new Date();
      const currencies = [...before.values()].some((c) => currencyIn(c) !== undefined);
      const reads: Round["reads"] = new Map();
      for (const { ready, askedAt, split } of answers) {
        for (const f of ready) {
          const comparable = await balanceCoversTheSame(f.familyQboId, f.family);
          const read = figuresOf(f, comparable, realmId, split.get(f.familyQboId)!, { before, after, currencies }, owners);
          reads.set(f.familyQboId, read === "again" ? read
            : { familyId: f.familyId, familyQboId: f.familyQboId, realmId, version: f.version, family: f.family, comparable, askedAt, checkedAt, read });
        }
      }
      made = true;
      if (upTo === whole) state.failed = 0;
      return { upTo, reads };
    } catch (e) {
      if (e instanceof Distrusted) throw e;
      // Nothing of the round is kept. The next family to be read is read alone, as ever, and says what is wrong.
      failed(e);
      return one();
    }
  }
}

/* The run itself. */

type RunState = {
  /** The job_run row of the run in hand, or null between runs. */
  runId: number | null;
  /** The last family read, in id order: the run, or the next one after a run that stopped, carries on after it. */
  after: string | null;
  /** Where the run in hand started: after the family an earlier run stopped at, or null from the first. */
  startedAfter: string | null;
  read: number; failed: number;
  /** Families this run passed over because the runs before it stopped at them (STOPS_AT_ONE_FAMILY). */
  passedOver?: number;
  /** Families this run passed over because they had no family record (`no_record`), counted among those not read. */
  noRecord?: number;
  /** A staff member asked for a run: the next wake starts it. */
  requested: { by: string; label: string | null; at: string } | null;
  /** The family the last runs stopped at, and how many runs in a row stopped there. */
  stoppedAt: { qboId: string; times: number } | null;
  /** How reading families together has gone in this run. Forgotten when it ends, so the next one starts afresh. */
  batch?: BatchState;
  /** How many requests the list of the company's invoices last took, kept from run to run: a number, for what a round costs. */
  listPages?: number;
};
const EMPTY: RunState = { runId: null, after: null, startedAfter: null, read: 0, failed: 0, requested: null, stoppedAt: null };

async function getState(tx?: Tx): Promise<RunState> {
  const [row] = await (tx ?? db).select().from(setting).where(eq(setting.key, RUN_KEY));
  const v = (row?.value ?? {}) as Partial<RunState>;
  const b = v.batch;
  return {
    ...(typeof v.listPages === "number" && v.listPages > 0 ? { listPages: v.listPages } : {}),
    runId: typeof v.runId === "number" ? v.runId : null, after: typeof v.after === "string" ? v.after : null,
    startedAfter: typeof v.startedAfter === "string" ? v.startedAfter : null,
    read: typeof v.read === "number" ? v.read : 0, failed: typeof v.failed === "number" ? v.failed : 0,
    ...(typeof v.passedOver === "number" ? { passedOver: v.passedOver } : {}),
    ...(typeof v.noRecord === "number" ? { noRecord: v.noRecord } : {}),
    requested: v.requested && typeof v.requested.by === "string" ? v.requested : null,
    stoppedAt: v.stoppedAt && typeof v.stoppedAt.qboId === "string" && typeof v.stoppedAt.times === "number" ? { qboId: v.stoppedAt.qboId, times: v.stoppedAt.times } : null,
    ...(b && typeof b.most === "number" && typeof b.failed === "number" && typeof b.again === "number"
      ? { batch: { most: b.most, failed: b.failed, again: b.again, kept: typeof b.kept === "number" ? b.kept : 0,
        refused: Array.isArray(b.refused) ? b.refused.filter((r) => typeof r?.id === "string" && typeof r?.version === "string").map(({ id, version }) => ({ id, version })) : [], off: typeof b.off === "string" ? b.off : null } } : {}),
  };
}
async function saveState(state: RunState, tx?: Tx): Promise<void> {
  await (tx ?? db).insert(setting).values({ key: RUN_KEY, value: state }).onConflictDoUpdate({ target: setting.key, set: { value: state, updatedAt: new Date() } });
}

/**
 * Every family the roster cache holds, in customer id order (numbers as numbers): the order a run reads them in, and
 * the run's place (`after`, `stoppedAt`) is a customer id, a money record. Each comes with the app family its own
 * family link names, read for every family in one query (only the family kind: a customer may have a student record
 * too), or null when it has none.
 */
async function familiesInOrder(): Promise<Listed[]> {
  const customers = [...(await familiesCustomers(null)).keys()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const links = await linksOfCustomers({ families: customers, students: [] });
  return customers.map((familyQboId) => ({ familyQboId, familyId: links.familyOfCustomer.get(familyQboId) ?? null }));
}
const isAfter = (id: string, cursor: string | null) => cursor === null || id.localeCompare(cursor, "en", { numeric: true }) > 0;

/** Due once a day: the last run that read everyone ended more than 24 hours ago, and the last attempt of any kind at least 15 minutes ago. */
async function due(now: Date): Promise<boolean> {
  const [lastOk] = await db.select().from(jobRun).where(and(eq(jobRun.job, MONEY_JOB), eq(jobRun.outcome, "ok"))).orderBy(desc(jobRun.id)).limit(1);
  if (lastOk?.finishedAt && now.getTime() - lastOk.finishedAt.getTime() <= DUE_MS) return false;
  const [last] = await db.select().from(jobRun).where(eq(jobRun.job, MONEY_JOB)).orderBy(desc(jobRun.id)).limit(1);
  return !last || now.getTime() - (last.finishedAt ?? last.startedAt).getTime() >= RETRY_MS;
}

/** At most one call through every `gapMs`, in turn. */
export function pacer(gapMs: number): () => Promise<void> {
  let next = 0;
  return async () => {
    const wait = next - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    next = Date.now() + gapMs;
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const STOP_WORDS: Record<string, string> = {
  not_connected: "QuickBooks isn't connected",
  needs_admin: "QuickBooks needs an Admin to connect it again",
  other_company: "the roster was read from another QuickBooks company than the connected one",
};

export type MoneyJobResult = { ran: false } | { ran: true; finished: boolean; ok: boolean };

/**
 * One wake's share of the run: called by the worker every minute (src/lib/jobs/runner.ts). Starts a run when one is
 * due (once a day) or a staff member asked for one, then goes through the families one at a time, in id order, with
 * PACE_MS between requests, until every family is read or the wake's budget is spent; what is left is read at the next
 * wake. A family's turn keeps what was read for it together with others (readTogether(): prepared in
 * memory, a round at a time, and gone with the wake), or reads it alone when that isn't certain. The run's place moves
 * on one family at a time, after each is kept or counted, so a crash between two families of a round loses neither.
 *
 * A family whose answer is refused (an odd answer, an id that can't be sent) is counted and passed over. Anything else
 * (QuickBooks unreachable, slow or refusing, the connection gone, another company) ends the run as failed, saying how
 * far it got: the next run, 15 minutes later, carries on from the family it stopped at. When STOPS_AT_ONE_FAMILY runs
 * in a row have stopped at the same family, the next one passes it over, counted as not read. One audit row per run, when it
 * ends. Nothing here runs twice at once: a second caller finds the lock taken and does nothing.
 */
export async function runMoneyJob(o: { now?: Date; budgetMs?: number; paceMs?: number } = {}): Promise<MoneyJobResult> {
  const now = o.now ?? new Date();
  return db.transaction(async (lockTx): Promise<MoneyJobResult> => {
    const [lock] = (await lockTx.execute(sql`select pg_try_advisory_xact_lock(${RUN_LOCK}) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return { ran: false };
    let state = await getState();
    const open = state.runId === null ? undefined
      : (await db.select().from(jobRun).where(and(eq(jobRun.id, state.runId), isNull(jobRun.outcome))))[0];
    if (!open) {
      if (!state.requested && !(await due(now))) return { ran: false };
      // Nothing to run and nothing to record, as for the other QuickBooks jobs: QuickBooks not connected, or connected but
      // only an Admin connecting again can mend it, or no roster to read families from (no membership shape, or a cache
      // read from another company than the connected one).
      const [conn, c, shape, source] = await Promise.all([connectionView(), getConnection(), getShape(), getRosterSource()]);
      if (!conn.connected || conn.needsAdmin || shape === null || source === null || source !== c?.realmId) return { ran: false };
      const [run] = await db.insert(jobRun).values({ job: MONEY_JOB, startedBy: state.requested?.by ?? "worker" }).returning();
      // A run that stopped part way left `after`: this one carries on from there. The place is read again and saved only
      // while the run is still open (as keepPlace() below): a change of company may have ended it and forgotten the place.
      const begun = await db.transaction(async (tx): Promise<RunState | null> => {
        const [still] = await tx.select({ id: jobRun.id }).from(jobRun).where(and(eq(jobRun.id, run!.id), isNull(jobRun.outcome))).for("update");
        if (!still) return null;
        // The company, looked at again after the run's row is there for others to see: a change of company whose end of
        // any run came before that row had stored its new company by then, so it is seen here. Nothing starts.
        if ((await moneyCompany(tx)) !== c!.realmId) {
          await tx.delete(jobRun).where(eq(jobRun.id, run!.id));
          return null;
        }
        const held = await getState(tx);
        const next = { ...held, runId: run!.id, startedAfter: held.after, read: 0, failed: 0, passedOver: undefined, noRecord: undefined, batch: undefined };
        await saveState(next, tx);
        return next;
      });
      if (!begun) return { ran: false };
      state = begun;
    }
    const runId = state.runId!;
    const listPages = { last: state.listPages ?? LIST_REQUESTS };
    const batch: BatchState = { ...freshBatchState(), ...state.batch, refused: [...(state.batch?.refused ?? [])] };
    // A run under way whose connection has gone, or needs an Admin to connect again, ends here without asking QuickBooks.
    const conn = await connectionView();
    const unusable = !conn.connected ? "not_connected" : conn.needsAdmin ? "needs_admin" : null;
    const requestedBy = state.requested;
    const families = await familiesInOrder();
    const total = families.length;
    const carriedOn = state.startedAfter !== null;
    // A run can be ended from outside while it reads (a change of QuickBooks company ends it and forgets its place):
    // then it writes nothing more, neither its place nor its outcome, which would carry the old company's ids over.
    const stillOpen = async () => (await db.select({ id: jobRun.id }).from(jobRun).where(and(eq(jobRun.id, runId), isNull(jobRun.outcome)))).length > 0;
    /** Saves the run's place, only while the run is open: its row is locked first, as whatever ends it changes that row before it forgets the place. */
    const keepPlace = () => db.transaction(async (tx): Promise<boolean> => {
      const [still] = await tx.select({ id: jobRun.id }).from(jobRun).where(and(eq(jobRun.id, runId), isNull(jobRun.outcome))).for("update");
      if (still) await saveState({ ...state, batch, listPages: listPages.last }, tx);
      return still !== undefined;
    });
    const finish = async (outcome: "ok" | "failed", detail: string, after: string | null, code?: string, stoppedAt: RunState["stoppedAt"] = null) => {
      await db.transaction(async (tx) => {
        const ended = await tx.update(jobRun).set({ finishedAt: new Date(), outcome, detail }).where(and(eq(jobRun.id, runId), isNull(jobRun.outcome))).returning({ id: jobRun.id });
        if (ended.length === 0) return;
        await saveState({ ...EMPTY, after, stoppedAt, listPages: listPages.last }, tx);
        await writeAudit({ actor: WORKER_ACTOR, action: outcome === "ok" ? "money.read_all" : "money.read_all.failed", targetType: "job_run", targetId: String(runId),
          after: { families: total, read: state.read, couldNotRead: state.failed, ...(carriedOn ? { carriedOnFromAnEarlierRun: true } : {}),
            ...(code ? { stoppedBy: code } : {}), ...(state.passedOver ? { passedOverAfterStops: state.passedOver } : {}),
            ...(state.noRecord ? { passedOverWithNoRecord: state.noRecord } : {}),
            // How the run was read, and so what it cost: the families read together (each other one alone), why it stopped
            // reading them together, and how many of those it read again alone.
            ...(batch.kept ? { readTogether: batch.kept } : {}), ...(batch.off ? { readOneAtATimeAfter: batch.off } : {}), ...(batch.again ? { readAgainAlone: batch.again } : {}),
            ...(requestedBy ? { askedBy: { id: requestedBy.by, label: requestedBy.label } } : {}) } }, tx);
      });
    };
    const done = () => `Read ${plural(state.read, "family", "families")}${state.failed ? `; ${plural(state.failed, "family", "families")} couldn't be read` : ""}`;

    if (unusable) {
      // The connection, not a family: the count of stops at one family is kept as it was.
      await finish("failed", `${done()} of ${total}, then stopped: ${STOP_WORDS[unusable]} (${unusable}). The next run carries on from there.`, state.after, unusable, state.stoppedAt);
      return { ran: true, finished: true, ok: false };
    }
    const pace = pacer(o.paceMs ?? PACE_MS);
    const deadline = Date.now() + (o.budgetMs ?? WAKE_BUDGET_MS);
    const prepare = readTogether({ pace, deadline, state: batch, listPages, save: keepPlace });
    const ahead = families.filter((f) => isAfter(f.familyQboId, state.after));
    const nextWake = async (): Promise<MoneyJobResult> => {
      return (await keepPlace()) ? { ran: true, finished: false, ok: true } : { ran: true, finished: true, ok: false };
    };
    let round: Round | null = null;
    for (const [at, { familyQboId, familyId }] of ahead.entries()) {
      // What a round has read is still kept once the wake's time is spent (QuickBooks is asked nothing for it); nothing more is asked.
      // Its answer was refused, and its row is still as that left it; otherwise that is forgotten, and it is read as any other.
      const isRefused = async () => {
        const at = familyId === null ? undefined : batch.refused.find((r) => r.id === String(familyId));
        if (familyId === null || at === undefined) return false;
        if (await keptAs(familyId, familyQboId, at.version)) return true;
        batch.refused = batch.refused.filter((r) => r !== at);
        return false;
      };
      const refusedBefore = await isRefused();
      if (Date.now() >= deadline && !refusedBefore && !round?.reads.has(familyQboId)) return nextWake();
      let outcome: ReadOutcome;
      if (familyId === null) {
        outcome = { ok: false, code: "no_record" };
      } else {
        if (!refusedBefore && (round === null || isAfter(familyQboId, round.upTo))) {
          round = await prepare(ahead.slice(at));
          if (!(await stillOpen())) return { ran: true, finished: true, ok: false };
          if (round.later) return nextWake();
        }
        const mine = round?.reads.get(familyQboId);
        // Looked at again: its answer may have been refused just now, by prepare(). It is stamped already, and taken off
        // the list here as its place is saved below.
        if (refusedBefore || (await isRefused())) {
          batch.refused = batch.refused.filter((r) => r.id !== String(familyId));
          outcome = { ok: false, code: "bad_answer" };
        } else try {
          let kept: ReadOutcome | "changed" | "again" | undefined = mine === undefined || mine === "again" ? mine : await keepBatchedRead(mine);
          if (kept === undefined || kept === "changed" || kept === "again") {
            if (Date.now() >= deadline) return nextWake();
            if (kept !== undefined && ++batch.again >= MOST_AGAIN) batch.off ??= "read_again";
            // Turned off while the run read: nothing more is asked or kept (its connection is forgotten in the same transaction).
            kept = (await pluginOn("quickbooks")) ? await readFamilyForRun(familyId, familyQboId, { pace }) : { ok: false, code: "not_connected" };
          } else if (kept.ok) batch.kept++;
          outcome = kept;
        } catch { outcome = { ok: false, code: "unexpected" }; }
      }
      if (!(await stillOpen())) return { ran: true, finished: true, ok: false };
      let passedOver = false;
      if (!outcome.ok && !PASS_OVER.has(outcome.code)) {
        const times = state.stoppedAt?.qboId === familyQboId ? state.stoppedAt.times + 1 : 1;
        if (times < STOPS_AT_ONE_FAMILY) {
          const why = STOP_WORDS[outcome.code] ?? "QuickBooks couldn't be read";
          await finish("failed", `${done()} of ${total}, then stopped: ${why} (${outcome.code.slice(0, 40)}). The next run carries on from there.`, state.after, outcome.code.slice(0, 40),
            { qboId: familyQboId, times });
          return { ran: true, finished: true, ok: false };
        }
        // The runs before this one stopped here too: this one counts the family as not read (its failed try is stamped
        // on its row, as for any read) and goes on to the families after it.
        passedOver = true;
      }
      state = { ...state, after: familyQboId, read: state.read + (outcome.ok ? 1 : 0), failed: state.failed + (outcome.ok ? 0 : 1),
        stoppedAt: passedOver || state.stoppedAt?.qboId === familyQboId ? null : state.stoppedAt, ...(passedOver ? { passedOver: (state.passedOver ?? 0) + 1 } : {}),
        ...(!outcome.ok && outcome.code === "no_record" ? { noRecord: (state.noRecord ?? 0) + 1 } : {}), batch };
      if (!(await keepPlace())) return { ran: true, finished: true, ok: false };
    }
    await finish("ok", `${done()}${carriedOn ? ", carrying on from where the last run stopped" : ""}.`, null);
    return { ran: true, finished: true, ok: true };
  });
}

export type AskResult = { ok: true } | { ok: false; reason: "running" | "asked" | "too_soon" | "not_connected" };

/**
 * A staff member asks for every family to be read now. The worker starts the run at its next wake, within a minute,
 * so the person's page never waits on QuickBooks. Refused while a run is under way or already asked for, within
 * ASK_GAP_MS of the last run's start, and while QuickBooks isn't connected.
 */
export async function askForMoneyRun(o: { actor: Actor & { id: string }; ip: string | null; permission: string }): Promise<AskResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${RUN_LOCK + 1})`); // two asks at once: one waits for the other
    const state = await getState(tx);
    const conn = await getConnection(tx);
    // Refused, too, while only an Admin connecting again can mend the connection: the worker would never start the run.
    if (!conn?.realmId || !conn.refreshTokenCiphertext || (await getRosterSource(tx)) !== conn.realmId || (await getShape(tx)) === null || (await connectionView()).needsAdmin) return { ok: false, reason: "not_connected" };
    if (state.runId !== null && (await tx.select().from(jobRun).where(and(eq(jobRun.id, state.runId), isNull(jobRun.outcome)))).length) return { ok: false, reason: "running" };
    if (state.requested) return { ok: false, reason: "asked" };
    const [last] = await tx.select().from(jobRun).where(eq(jobRun.job, MONEY_JOB)).orderBy(desc(jobRun.id)).limit(1);
    if (last && Date.now() - last.startedAt.getTime() < ASK_GAP_MS) return { ok: false, reason: "too_soon" };
    await saveState({ ...state, requested: { by: o.actor.id, label: o.actor.label, at: new Date().toISOString() } }, tx);
    await writeAudit({ actor: o.actor, action: "money.read_all.ask", permission: o.permission, targetType: "job_run", ip: o.ip }, tx);
    return { ok: true };
  });
}

export type MoneyRunView = {
  /** The run under way: when it started, and how far it has got. */
  running: { startedAt: string; read: number; failed: number } | null;
  /** A run was asked for and the worker hasn't started it yet. */
  asked: boolean;
  /** The last run that ended. */
  last: { finishedAt: string; ok: boolean; detail: string | null } | null;
};

/** How the worker's read of every family stands, for the Balances page. */
export async function moneyRunView(): Promise<MoneyRunView> {
  const state = await getState();
  const [open] = state.runId === null ? [] : await db.select().from(jobRun).where(and(eq(jobRun.id, state.runId), isNull(jobRun.outcome)));
  const [last] = await db.select().from(jobRun).where(and(eq(jobRun.job, MONEY_JOB), sql`${jobRun.outcome} is not null`)).orderBy(desc(jobRun.id)).limit(1);
  return {
    running: open ? { startedAt: open.startedAt.toISOString(), read: state.read, failed: state.failed } : null,
    asked: state.requested !== null && !open,
    last: last?.finishedAt ? { finishedAt: last.finishedAt.toISOString(), ok: last.outcome === "ok", detail: last.detail } : null,
  };
}
