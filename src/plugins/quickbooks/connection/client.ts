import { db } from "@/lib/db/client";
import { qboConnection, type QboCallReason, type QboEnvironment, type QboMode, type QboWriteReason } from "@/lib/db/schema";
import { secretBox, SecretBoxError } from "@/lib/crypto/secret-box";
import { writeAudit } from "@/lib/audit/log";
import { LEAST_PAID_CENTS } from "@/lib/store/rules";
import { errorNeedsAdmin, failureWords, intuitTid, qboEndpoints, QboError, QBO_MINOR_VERSION } from "./endpoints";
import { counted, readKind } from "./call-counts";
import { oauthEndpoints } from "./discovery";
import { relayRefresh } from "./relay";
import { isRequestId } from "./request-id";

const TIMEOUT_MS = 15_000;
const REFRESH_EARLY_MS = 5 * 60_000;
export const QBO_PAGE = 1000;
export const QBO_AAD = { secret: "qbo:client-secret", access: "qbo:access-token", refresh: "qbo:refresh-token" } as const;
export const WORKER_ACTOR = { door: "system", id: null, label: "worker" } as const;

export type TokenSet = { accessToken: string; refreshToken: string; accessExpiresAt: Date; refreshExpiresAt: Date };
export type QboApp = { clientId: string; clientSecret: string };

/** One request to Intuit's token endpoint (a code exchange or a refresh). Failures keep Intuit's error code and none of its text. */
export async function tokenRequest(form: Record<string, string>, app: QboApp, environment: QboEnvironment): Promise<TokenSet> {
  const endpoint = (await oauthEndpoints(environment)).token;
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST", body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error",
      headers: { authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`, accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    });
  } catch {
    throw new QboError("Couldn't reach Intuit.", "unreachable");
  }
  const body = (await res.json().catch(() => ({}))) as unknown;
  const tokens = res.ok ? tokenSetFrom(body) : null;
  if (!tokens) throw intuitRefusal(body, res.status, intuitTid(res));
  return tokens;
}

/**
 * A token answer in Intuit's form (from Intuit, or passed through by the relay) as a token set; null when it isn't one.
 * The lifetimes are counted from now.
 */
export function tokenSetFrom(answer: unknown): TokenSet | null {
  const body = (typeof answer === "object" && answer !== null ? answer : {}) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; x_refresh_token_expires_in?: unknown };
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string") return null;
  const seconds = (v: unknown, fallback: number) => (typeof v === "number" && v > 0 ? v : fallback);
  const now = Date.now();
  return {
    accessToken: body.access_token, refreshToken: body.refresh_token,
    accessExpiresAt: new Date(now + seconds(body.expires_in, 3600) * 1000),
    refreshExpiresAt: new Date(now + seconds(body.x_refresh_token_expires_in, 100 * 86_400) * 1000),
  };
}

/** Intuit's refusal of a token request: its error word when it is one (`invalid_grant`, ...), else the HTTP status. None of its text. */
export function intuitRefusal(answer: unknown, status: number, tid: string | null): QboError {
  const error = typeof answer === "object" && answer !== null ? (answer as { error?: unknown }).error : undefined;
  const code = typeof error === "string" && /^[a-z_]{1,40}$/.test(error) ? error : `http_${status}`;
  return new QboError(code === "invalid_grant" ? "Intuit no longer accepts this connection. Connect QuickBooks again." : "Intuit refused the request.", code, tid);
}

/**
 * Which QuickBooks a mode's tokens are for: the club's own app's keys' `environment`, or the relay's own
 * `relay_environment`, chosen with step 2's press. Each mode keeps its own, so a relay connect started and left never
 * changes what the own app's keys are for. With the row's `token_mode` it is the environment of the tokens held.
 */
export function environmentOf(c: Pick<typeof qboConnection.$inferSelect, "environment" | "relayEnvironment">, mode: QboMode | null | undefined): QboEnvironment | null {
  return mode === "relay" ? c.relayEnvironment : mode === "own_app" ? c.environment : null;
}

/**
 * The club's own Intuit app's keys from the connection row, the secret opened; null when the row holds none (a club
 * connecting through Boosters Rocket). Throws SecretBoxError when the secret can't be read with this server's key.
 */
export function ownAppOf(c: Pick<typeof qboConnection.$inferSelect, "clientId" | "clientSecretCiphertext" | "clientSecretKeyId">, box = secretBox()): QboApp | null {
  if (!c.clientId || !c.clientSecretCiphertext || !c.clientSecretKeyId) return null;
  return { clientId: c.clientId, clientSecret: box.open({ ciphertext: c.clientSecretCiphertext, keyId: c.clientSecretKeyId }, QBO_AAD.secret) };
}

/** The columns that hold a token set, sealed, with the refresh recorded and any earlier error cleared. */
export function sealTokens(t: TokenSet) {
  const box = secretBox();
  const access = box.seal(t.accessToken, QBO_AAD.access), refresh = box.seal(t.refreshToken, QBO_AAD.refresh);
  return {
    accessTokenCiphertext: access.ciphertext, accessTokenKeyId: access.keyId, accessExpiresAt: t.accessExpiresAt,
    refreshTokenCiphertext: refresh.ciphertext, refreshTokenKeyId: refresh.keyId, refreshExpiresAt: t.refreshExpiresAt,
    lastTokenRefreshAt: new Date(), lastError: null, lastErrorAt: null, updatedAt: new Date(),
  };
}

type Access = { token: string; realmId: string; environment: QboEnvironment };
type Refreshed = { ok: true; access: Access } | { ok: false; error: QboError };

/** The saved access token, still sealed, when it has more than 5 minutes left; null when it must be refreshed first. */
const savedToken = (c: typeof qboConnection.$inferSelect) =>
  c.accessTokenCiphertext && c.accessTokenKeyId && c.accessExpiresAt && c.accessExpiresAt.getTime() - Date.now() > REFRESH_EARLY_MS
    ? { ciphertext: c.accessTokenCiphertext, keyId: c.accessTokenKeyId } : null;

/** Postgres could not take a lock at once (lock_not_available). Drizzle wraps the driver's error, so its cause is read too. */
const lockNotAvailable = (e: unknown): boolean => {
  const code = (v: unknown) => (typeof v === "object" && v !== null ? (v as { code?: unknown }).code : undefined);
  return code(e) === "55P03" || code((e as { cause?: unknown } | null)?.cause) === "55P03";
};

/**
 * A usable access token. Refreshes it when it is expired or within 5 minutes of expiring (or when `force` is set), under
 * a lock on the connection row: Intuit's refresh token works once, so two callers must never both spend it (spec §4).
 *
 * A caller waits its turn for that lock, through another caller's request to Intuit if need be. With `noWait` it does
 * not: when the row is locked, the call ends at once as "busy" and holds nothing.
 */
export async function accessToken(o: { force?: boolean; noWait?: boolean } = {}): Promise<Access> {
  let r: Refreshed;
  try {
    r = await tokenUnderLock(o);
  } catch (e) {
    if (o.noWait && lockNotAvailable(e)) throw new QboError("QuickBooks is busy just now.", "busy");
    throw e;
  }
  if (!r.ok) throw r.error;
  return r.access;
}

function tokenUnderLock(o: { force?: boolean; noWait?: boolean }): Promise<Refreshed> {
  return db.transaction(async (tx): Promise<Refreshed> => {
    const [c] = await (o.noWait ? tx.select().from(qboConnection).for("update", { noWait: true }) : tx.select().from(qboConnection).for("update"));
    const environment = c ? environmentOf(c, c.tokenMode) : null;
    if (!c?.realmId || !c.refreshTokenCiphertext || !c.refreshTokenKeyId || !environment) return { ok: false, error: new QboError("QuickBooks isn't connected.", "not_connected") };
    try {
      const box = secretBox(); // inside the try: a server key that can't be used is recorded like any unreadable secret
      const saved = o.force ? null : savedToken(c);
      if (saved) return { ok: true, access: { token: box.open(saved, QBO_AAD.access), realmId: c.realmId, environment } };
      const refreshToken = box.open({ ciphertext: c.refreshTokenCiphertext, keyId: c.refreshTokenKeyId }, QBO_AAD.refresh);
      // Refreshed by the app that issued the tokens held (`token_mode`), never by the mode the next Connect uses: a club
      // that chose the relay and hasn't connected through it yet keeps refreshing with its own app's keys. Through the
      // relay the answer is Intuit's own, passed on, and its refusals are read as Intuit's (`invalid_grant`).
      let t: TokenSet;
      if (c.tokenMode === "relay") t = await relayRefresh(environment, refreshToken);
      else {
        const app = ownAppOf(c, box);
        if (!app) throw new QboError("The saved QuickBooks keys can't be read with this server's encryption key. Connect QuickBooks again.", "unreadable");
        t = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, app, environment);
      }
      // The new refresh token is stored before anything else is done with the answer: the old one is spent.
      await tx.update(qboConnection).set(sealTokens(t));
      return { ok: true, access: { token: t.accessToken, realmId: c.realmId, environment } };
    } catch (e) {
      const error = e instanceof QboError ? e
        : e instanceof SecretBoxError ? new QboError("The saved QuickBooks keys can't be read with this server's encryption key. Connect QuickBooks again.", "unreadable")
        : null;
      if (!error) throw e;
      // Returned, not thrown, so this record of the failure is committed. Audited only when the error changes, so a
      // failure repeated on every try doesn't bury the log; the time of the latest try is always kept.
      const lastError = failureWords(error);
      await tx.update(qboConnection).set({ lastError, lastErrorAt: new Date(), updatedAt: new Date() });
      // Intuit's reference differs on every try, so it isn't what makes the error a new one.
      const withoutReference = (words: string | null) => words?.replace(/ Intuit reference: [A-Za-z0-9-]+\./, "") ?? null;
      if (withoutReference(lastError) !== withoutReference(c.lastError)) await writeAudit({ actor: WORKER_ACTOR,
        action: c.tokenMode === "relay" ? "quickbooks.relay.token_refresh.failed" : "quickbooks.token_refresh.failed", targetType: "qbo_connection", targetId: "singleton", after: { code: error.code } }, tx);
      return { ok: false, error };
    }
  });
}

/** The refresh a page load started, which the others in this process wait for. `forced`: it will not settle for the saved token. */
let pageRefresh: { forced: boolean; work: Promise<Access> } | null = null;

/**
 * The access token for a parent's page load, and for a parent's save. A page load must not wait in line for the connection row, or keep a
 * database connection after the page has given up: a refresh holds the row through its request to Intuit, 15 seconds
 * when Intuit hangs, and callers queued behind it would each hold one of the pool's 10 connections, then each make
 * that request in turn.
 *
 * A saved token that is still good is read with no lock at all. One that needs refreshing is refreshed by one caller
 * in this process; the others wait for that refresh in memory, each for as long as its own page will wait. The refresh
 * takes the row only if it is free (`noWait`): held by a job or by another copy of the portal, the answer is "busy".
 * So however many pages are loading, one database connection at most is kept for a refresh.
 */
async function accessTokenForPage(force: boolean): Promise<Access> {
  if (!force) {
    const [c] = await db.select().from(qboConnection); // a plain read: no row lock
    const saved = c?.realmId && c.refreshTokenCiphertext ? savedToken(c) : null;
    const environment = c ? environmentOf(c, c.tokenMode) : null;
    if (c?.realmId && saved && environment) {
      // A key that can't be read is left to the refresh below, which records it.
      try { return { token: secretBox().open(saved, QBO_AAD.access), realmId: c.realmId, environment }; } catch (e) { if (!(e instanceof SecretBoxError)) throw e; }
    }
  }
  if (!pageRefresh || (force && !pageRefresh.forced)) {
    const mine = { forced: force, work: accessToken({ force, noWait: true }).finally(() => { if (pageRefresh === mine) pageRefresh = null; }) };
    pageRefresh = mine;
  }
  return pageRefresh.work;
}

export type QboGetOptions = {
  /** What the read is for, for the count of calls (./call-counts.ts): always given, never worked out. */
  reason: QboCallReason;
  /** How long one request may take. The roster's reads keep the default; a parent's page load asks for less. */
  timeoutMs?: number;
  /** The caller's own deadline for everything it is doing: when it fires, the call ends as a timeout. */
  signal?: AbortSignal;
  /** Try once more, after a short random wait, when QuickBooks answers 429 or 5xx. */
  retry?: boolean;
  /** The company the caller means to read. When another company is the connected one, nothing is asked of it. */
  realmId?: string;
  /**
   * For a parent's page load, which must answer soon and leave nothing queued behind it. Refuses at once when the saved
   * connection error is one only an Admin can fix (errorNeedsAdmin), and never waits in line for the connection row:
   * the token comes from accessTokenForPage(), which refuses as "busy" when the row is held elsewhere.
   */
  failFast?: boolean;
  /** Waited for before each request is sent, a retry included: the worker's read of every family keeps its gentle pace with it. */
  pace?: () => Promise<void>;
};

const RETRY_WAIT_MS = { min: 150, spread: 350 };
const timedOut = () => new QboError("QuickBooks took too long to answer.", "timeout");

/** `work`, given up on when `signal` fires. The work itself carries on (a token refresh must finish and be saved); only the wait ends. */
function within<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => { work.catch(() => {}); reject(timedOut()); };
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

const pause = (ms: number, signal: AbortSignal | undefined) => within(new Promise<void>((r) => setTimeout(r, ms)), signal);

/** Refuses when the saved connection error is one only an Admin can fix (QboGetOptions.failFast). A plain read: no row lock. */
async function refuseWhenOnlyAnAdminCanFixIt(): Promise<void> {
  const [c] = await db.select({ lastError: qboConnection.lastError }).from(qboConnection);
  if (errorNeedsAdmin(c?.lastError)) throw new QboError("QuickBooks needs to be connected again.", "needs_admin");
}

/**
 * GET one QuickBooks API path. Every read goes through here. The one thing this module can change in QuickBooks is a
 * customer's phone and billing address, through qboUpdateCustomerContact() at the foot of the file and nothing else
 * (tests/unit/quickbooks-writes.test.ts), and since the second write, its email field (qboUpdateCustomerEmail, below it).
 */
export async function qboGet(path: string, params: Record<string, string>, o: QboGetOptions): Promise<unknown> {
  if (o.failFast) await refuseWhenOnlyAnAdminCanFixIt();
  let force = false, refreshed = false, retried = false;
  for (;;) {
    const a = await within(o.failFast ? accessTokenForPage(force) : accessToken({ force }), o.signal);
    force = false;
    if (o.realmId !== undefined && a.realmId !== o.realmId) throw new QboError("A different QuickBooks company is connected.", "other_company");
    const url = new URL(`${qboEndpoints().api[a.environment]}/v3/company/${encodeURIComponent(a.realmId)}/${path}`);
    for (const [k, v] of Object.entries({ ...params, minorversion: QBO_MINOR_VERSION })) url.searchParams.set(k, v);
    if (o.pace) await within(o.pace(), o.signal);
    const timeout = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
    const gaveUp = () => timeout.aborted || o.signal?.aborted === true;
    let res: Response;
    try {
      // The counting point of every read: each request, a page, a retry and the second try after a 401 included, is
      // counted as its answer's headers arrive. A new kind of read that comes through here needs nothing more than a
      // case in readKind(); one that doesn't (a POST to /batch, say) wraps its own fetch in counted(), as the writes
      // below do, and tests/unit/quickbooks-call-counts.test.ts fails until it does.
      res = await counted({ environment: a.environment, kind: readKind(path), reason: o.reason }, () =>
        fetch(url, { method: "GET", headers: { authorization: `Bearer ${a.token}`, accept: "application/json" }, signal: o.signal ? AbortSignal.any([timeout, o.signal]) : timeout, redirect: "error" }));
    } catch {
      throw gaveUp() ? timedOut() : new QboError("Couldn't reach QuickBooks.", "unreachable");
    }
    if (res.status === 401 && !refreshed) { refreshed = true; force = true; continue; } // the token was revoked or replaced: refresh once and try again
    if (o.retry && !retried && (res.status === 429 || res.status >= 500)) {
      retried = true;
      await res.body?.cancel().catch(() => {});
      await pause(RETRY_WAIT_MS.min + Math.random() * RETRY_WAIT_MS.spread, o.signal); // jitter: callers refused together don't come back together
      continue;
    }
    if (!res.ok) throw new QboError("QuickBooks refused the request.", `http_${res.status}`, intuitTid(res));
    try { return await res.json(); } catch { throw gaveUp() ? timedOut() : new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer"); }
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const badAnswer = () => new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer");

/**
 * The rows of a query answer. Every query the portal sends is read through here, because an answer with no rows is
 * acted on: no invoices is shown to a parent as "nothing owed", and no customers would be saved as an empty roster,
 * which ends every parent's access. So "no rows" is taken from one shape only, the one QuickBooks gives: an object
 * whose QueryResponse is an object holding no rows at all. Anything else with status 200 is refused, never read as an
 * empty list: a body that isn't an object, a missing QueryResponse, rows that aren't a list, rows of another entity.
 * A Fault sent with status 200 is a refusal and gets its own code ("fault"); none of its text is kept.
 */
function strictRowsOf(body: unknown, entity: string): Record<string, unknown>[] {
  if (!isPlainObject(body)) throw badAnswer();
  if ("Fault" in body || "fault" in body) throw new QboError("QuickBooks refused the request.", "fault");
  const answer = body.QueryResponse;
  if (!isPlainObject(answer)) throw badAnswer();
  const rows = answer[entity];
  if (rows === undefined) {
    // Only paging numbers may sit beside no rows: a list or an object here is the answer to some other question.
    if (Object.values(answer).some((v) => typeof v === "object" && v !== null)) throw badAnswer();
    return [];
  }
  if (!Array.isArray(rows)) throw badAnswer();
  return rows as Record<string, unknown>[];
}

/**
 * Every customer, a page at a time, in Id order: without an order a customer could be skipped or repeated between
 * pages. `where` is fixed text from this codebase, never anything a person typed. Each page is read strictly
 * (strictRowsOf): a 200 that isn't a query answer fails the whole read, and is never a short last page.
 */
export async function qboQueryAll(entity: "Customer", where: string, o: QboGetOptions): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let start = 1; ; start += QBO_PAGE) {
    // With where = "Active in (true, false)" this is the string verified against the sandbox on 2026-11-11 (spec §8),
    // starting at 1. Don't change it without trying the new string there first.
    const page = strictRowsOf(await qboGet("query", { query: `select * from ${entity}${where ? ` where ${where}` : ""} orderby Id startposition ${start} maxresults ${QBO_PAGE}` }, o), entity);
    out.push(...page);
    if (page.length < QBO_PAGE) return out;
  }
}

/** Every customer type, in one request with no paging clause, read strictly like the customers. */
export async function qboCustomerTypes(o: QboGetOptions): Promise<Record<string, unknown>[]> {
  // The string verified against the sandbox on 2026-11-11 (spec §8). Don't change it (a paging clause, say) without
  // trying the new string there first.
  return strictRowsOf(await qboGet("query", { query: "select * from CustomerType" }, o), "CustomerType");
}

/** A QuickBooks record id as it may go into query text or a path: digits only. Anything else is never sent. */
export const isQboId = (id: string): boolean => /^\d{1,19}$/.test(id);

/**
 * The invoice queries, exactly as they are sent. NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY: every other query
 * string in this file was verified in the sandbox before it was built on (spec §8), and nobody could reach the sandbox
 * for these. The owner's sandbox check must confirm, with `include=invoiceLink` and `minorversion` 75:
 *   1. that `inForm` is accepted (CustomerRef in a quoted list, ordered by Id, paged), or that QuickBooks answers it
 *      with HTTP 400 (or a Fault with status 200), in which case qboInvoices() falls back to `oneForm`, one query per
 *      customer;
 *   2. that `oneForm` is accepted;
 *   3. that each returns only the invoices of the customers named, with `InvoiceLink` on those payable online.
 * Don't change either string without trying the new one there first. The ids are checked by isQboId() before they
 * reach a string; nothing else is ever put into query text.
 */
export const INVOICE_QUERIES = {
  inForm: (customerIds: string[], start: number) =>
    `select * from Invoice where CustomerRef in (${customerIds.map((id) => `'${id}'`).join(",")}) orderby Id startposition ${start} maxresults ${QBO_PAGE}`,
  oneForm: (customerId: string, start: number) =>
    `select * from Invoice where CustomerRef = '${customerId}' orderby Id startposition ${start} maxresults ${QBO_PAGE}`,
} as const;
/** What makes QuickBooks send InvoiceLink at all (v1 spec §8.3). */
export const INVOICE_INCLUDE = "invoiceLink";

/**
 * The item query, exactly as it is sent: QuickBooks' products and services, for staff to choose what a payment
 * requirement is met by. NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY, like INVOICE_QUERIES above: nobody could
 * reach the sandbox for it. The owner's sandbox check must confirm, with `minorversion` 75:
 *   1. that it is accepted, paged and ordered as the customer query is (`orderby Id startposition 1 maxresults 1000`);
 *   2. that it answers the company's active products and services, each with `Id`, `Name`, `Type` and `Active`, and
 *      that a company with none answers a QueryResponse holding no rows (strictRowsOf);
 *   3. that the `Id` of each is the `ItemRef.value` its invoice lines carry (itemsOf in src/plugins/quickbooks/money/invoices.ts).
 * Don't change it without trying the new one there first.
 */
export const ITEM_QUERY = (start: number) => `select * from Item orderby Id startposition ${start} maxresults ${QBO_PAGE}`;

/** Every product and service, a page at a time, read strictly: a 200 that isn't a query answer fails the whole read. */
export async function qboItems(o: QboGetOptions): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let start = 1; ; start += QBO_PAGE) {
    const page = strictRowsOf(await qboGet("query", { query: ITEM_QUERY(start) }, o), "Item");
    out.push(...page);
    if (page.length < QBO_PAGE) return out;
  }
}

/** True once the in-form was refused (a 400, or a Fault) and the one-customer form then worked: kept for the life of the process. */
let invoicesOneCustomerAtATime = false;

async function invoicePages(query: (start: number) => string, o: QboGetOptions): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let start = 1; ; start += QBO_PAGE) {
    const page = strictRowsOf(await qboGet("query", { query: query(start), include: INVOICE_INCLUDE }, o), "Invoice");
    out.push(...page);
    if (page.length < QBO_PAGE) return out;
  }
}

/**
 * Every invoice raised on these customers, with its pay link where QuickBooks gives one. The ids come from the roster
 * cache, never from a request; one that isn't digits only is refused here, before any query text is built.
 */
export async function qboInvoices(customerIds: string[], o: QboGetOptions): Promise<Record<string, unknown>[]> {
  const ids = [...new Set(customerIds)];
  if (!ids.length || !ids.every(isQboId)) throw new QboError("That isn't a QuickBooks customer.", "bad_id");
  const oneAtATime = async () => {
    const out: Record<string, unknown>[] = [];
    for (const id of ids) out.push(...await invoicePages((start) => INVOICE_QUERIES.oneForm(id, start), o));
    return out;
  };
  if (ids.length === 1 || invoicesOneCustomerAtATime) return oneAtATime();
  try {
    return await invoicePages((start) => INVOICE_QUERIES.inForm(ids, start), o);
  } catch (e) {
    // The form itself was refused: with a 400, or with a Fault sent as a 200. Anything else is not about the form.
    if (!(e instanceof QboError) || (e.code !== "http_400" && e.code !== "fault")) throw e;
  }
  const rows = await oneAtATime();
  invoicesOneCustomerAtATime = true; // remembered only once the other form has worked
  return rows;
}

/** One customer, read by id: used for its BalanceWithJobs, the cross-check on a family's total (v1 spec §8.3). */
export async function qboCustomerById(customerId: string, o: QboGetOptions): Promise<Record<string, unknown> | null> {
  if (!isQboId(customerId)) throw new QboError("That isn't a QuickBooks customer.", "bad_id");
  const customer = ((await qboGet(`customer/${customerId}`, {}, o)) as { Customer?: unknown } | null)?.Customer;
  return typeof customer === "object" && customer !== null && !Array.isArray(customer) ? (customer as Record<string, unknown>) : null;
}

export type CustomerAddress = { line1: string; line2: string; city: string; region: string; postalCode: string; country: string };
/** What a contact update may change: the phone, the billing address, or both. A part left out is not sent, and so not touched. */
export type CustomerContactChange = { phone?: string; address?: CustomerAddress };

/**
 * The one write the portal sends to QuickBooks, exactly as it is sent, and the Fault codes its callers rely on.
 * NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY: nobody could reach the sandbox when this was built, so it follows
 * Intuit's documentation as remembered. The owner's sandbox check must confirm, with `minorversion` 75:
 *   1. `POST /v3/company/<realm>/customer` with `{ Id, SyncToken, sparse: true, PrimaryPhone: { FreeFormNumber } }`
 *      answers 200 with `{ Customer: {...} }`, changes the phone and nothing else (DisplayName, the email, ParentRef,
 *      CustomerTypeRef, Active and BillAddr are as they were), and raises SyncToken;
 *   2. the same with `BillAddr: { Line1, Line2, Line3, Line4, Line5, City, CountrySubDivisionCode, PostalCode, Country }`
 *      replaces the billing address, and the phone is as it was;
 *   3. HOW A FIELD IS CLEARED. This sends an empty string: `PrimaryPhone: { FreeFormNumber: "" }` for no phone, and
 *      `""` for each part of the address left empty (Line3 to Line5 always, since the portal shows two lines). Confirm
 *      that QuickBooks accepts the empty strings and that the field is then empty in QuickBooks. If it refuses them, or
 *      keeps the old value, `body` below is the one place to change, and tests/helpers/qbo-stub.ts must follow it;
 *   4. an update with an old SyncToken answers HTTP 400 with `Fault.Error[0].code` "5010" (`faults.stale`) and
 *      changes nothing;
 *   5. a value QuickBooks will not take (a phone of 31 characters, say) answers HTTP 400 with a code that
 *      `faults.validation` matches (2xxx, or 6000), and changes nothing;
 *   6. for the record: a duplicate DisplayName is "6240" (`faults.duplicateName`). This update never sends a name, so
 *      the code is kept only to name it in the audit log if it ever comes back.
 * A stale object, a duplicate name and a validation failure all arrive as HTTP 400: the code is what tells them apart.
 * Don't change the body without trying the new one in the sandbox first.
 */
export const CUSTOMER_UPDATE = {
  /** A create and an update share this address; `sparse: true` with an Id and a SyncToken makes it an update of the fields sent. */
  path: "customer",
  body: (customerId: string, syncToken: string, change: CustomerContactChange) => ({
    Id: customerId, SyncToken: syncToken, sparse: true,
    ...(change.phone !== undefined ? { PrimaryPhone: { FreeFormNumber: change.phone } } : {}),
    ...(change.address !== undefined ? { BillAddr: {
      Line1: change.address.line1, Line2: change.address.line2, Line3: "", Line4: "", Line5: "",
      City: change.address.city, CountrySubDivisionCode: change.address.region, PostalCode: change.address.postalCode, Country: change.address.country,
    } } : {}),
  }),
  faults: { stale: "5010", duplicateName: "6240", validation: /^(2\d{3}|6000)$/ },
} as const;

/**
 * The code QuickBooks gave a write it refused (`e.code` is `fault_<code>`), or null when the failure was something
 * else: a server error is never one, whatever code came with it (refusalCode).
 */
export const faultCodeOf = (e: QboError): string | null => /^fault_(\d{1,6})$/.exec(e.code)?.[1] ?? null;

/**
 * What a write that didn't get a 2xx is called: QuickBooks' own code, and none of its words.
 *
 * A 4xx is a refusal: QuickBooks read the request and changed nothing. It is `fault_<code>` from
 * `Fault.Error[0].code`, else `http_<status>`. A 5xx is not a refusal, whatever is in it. QuickBooks sends its system
 * errors as a 500 or a 503 with a Fault inside, and after one nobody can say the change wasn't made. So the status
 * comes first there, `http_<status>` or `http_<status>_fault_<code>`, and no caller reads that Fault code as "stale"
 * or "a value it won't take", or tells a parent that nothing was changed. A 401 and a 429 are the connection's trouble,
 * not the change's, and keep their status whatever Fault comes with them: the change waits, and isn't refused.
 */
async function refusalCode(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const fault = (body?.Fault ?? body?.fault) as Record<string, unknown> | undefined;
  const errors = fault?.Error ?? fault?.error;
  const first = (Array.isArray(errors) ? errors[0] : undefined) as { code?: unknown } | null | undefined;
  const code = typeof first?.code === "string" && /^\d{1,6}$/.test(first.code) ? first.code : null;
  if (res.status === 401 || res.status === 429) return `http_${res.status}`;
  if (res.status >= 400 && res.status < 500) return code === null ? `http_${res.status}` : `fault_${code}`;
  return code === null ? `http_${res.status}` : `http_${res.status}_fault_${code}`;
}

/**
 * What a failure to get an access token for the write is called: its own code with this in front (`token_busy`,
 * `token_unreachable`, `token_timeout`, `token_http_503`). The token comes before anything is sent, or after
 * QuickBooks refused what was sent without reading it (a 401), so such a failure always means nothing was changed.
 * Without the mark, Intuit's token endpoint being down would read like a write whose answer was lost.
 */
export const NO_TOKEN = "token_";

export type QboWriteOptions = {
  /** What the write is for, for the count of calls (./call-counts.ts): never `parent`. */
  reason: QboWriteReason;
  /** The company the caller means to change, as the roster cache names it. When another company is connected, nothing is sent. */
  realmId: string;
  /** How long the request may take. */
  timeoutMs?: number;
  /** The caller's own deadline for everything it is doing. */
  signal?: AbortSignal;
  /**
   * Intuit's `requestid`, sent beside `minorversion` (./request-id.ts): the same ID only for the same request. The
   * caller makes it with requestIdOf() from the key it keeps for the change and the arguments it sends; this module
   * never makes one up, and a write with none is refused before anything is sent (`no_request_id`). The 401's resend
   * below sends the same request again, so it carries the same ID.
   */
  requestId: string;
};

/** Refuses a write with no request ID the portal made, before anything is sent: nothing reaches QuickBooks without one. */
function requireRequestId(o: QboWriteOptions): void {
  if (!isRequestId(o.requestId)) throw new QboError("The change has no request ID.", "no_request_id");
}

/**
 * Changes one customer's phone, billing address or both: the only request this module sends to the QuickBooks API
 * that is not a GET. `syncToken` is the version the person editing was shown; QuickBooks refuses the change when the
 * record has moved on since (`fault_5010`), and nothing is overwritten. It returns the customer as QuickBooks now has it.
 *
 * Like a parent's reads, it refuses at once when only an Admin can fix the connection, asks nothing of a company
 * other than the one the caller means, and never waits in line for the connection row: a parent is waiting on the
 * save, so the token comes from accessTokenForPage(), which refuses as "busy" when the row is held elsewhere, before
 * anything is sent. A 401 is answered by one token refresh and one more try: QuickBooks did not act on a request it
 * refused to authenticate. Nothing else is tried twice: after a timeout or a 5xx the portal can't know whether the
 * change was made, and sending it again could only meet its own new SyncToken.
 *
 * How it fails is in the error's code, which is what its caller tells a parent by. A failure to get a token is marked
 * NO_TOKEN (nothing was changed); a 4xx is QuickBooks' refusal (nothing was changed); a timeout, a lost connection, an
 * unreadable answer and any 5xx came after the request went, and the change may have been made (refusalCode).
 *
 * `customerId` is the caller's to get right: it comes from the session's own roster record, never from a request.
 */
export async function qboUpdateCustomerContact(customerId: string, syncToken: string, change: CustomerContactChange, o: QboWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(customerId) || !/^\d{1,20}$/.test(syncToken)) throw new QboError("That isn't a QuickBooks customer.", "bad_id");
  if (change.phone === undefined && change.address === undefined) throw new QboError("There is nothing to change.", "nothing_to_change");
  requireRequestId(o);
  await refuseWhenOnlyAnAdminCanFixIt();
  const body = JSON.stringify(CUSTOMER_UPDATE.body(customerId, syncToken, change));
  let force = false, refreshed = false;
  for (;;) {
    const a = await within(accessTokenForPage(force), o.signal).catch((e: unknown) => { throw e instanceof QboError ? new QboError(e.message, `${NO_TOKEN}${e.code}`, e.tid) : e; });
    force = false;
    if (a.realmId !== o.realmId) throw new QboError("A different QuickBooks company is connected.", "other_company");
    const url = new URL(`${qboEndpoints().api[a.environment]}/v3/company/${encodeURIComponent(a.realmId)}/${CUSTOMER_UPDATE.path}`);
    url.searchParams.set("minorversion", QBO_MINOR_VERSION);
    url.searchParams.set("requestid", o.requestId);
    const timeout = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
    const gaveUp = () => timeout.aborted || o.signal?.aborted === true;
    let res: Response;
    try {
      res = await counted({ environment: a.environment, kind: "write", reason: o.reason }, () =>
        fetch(url, { method: "POST", body, headers: { authorization: `Bearer ${a.token}`, accept: "application/json", "content-type": "application/json" },
          signal: o.signal ? AbortSignal.any([timeout, o.signal]) : timeout, redirect: "error" }));
    } catch {
      throw gaveUp() ? timedOut() : new QboError("Couldn't reach QuickBooks.", "unreachable");
    }
    if (res.status === 401 && !refreshed) { // the token was revoked or replaced: refresh once and send it again
      refreshed = true; force = true;
      await res.body?.cancel().catch(() => {});
      continue;
    }
    if (!res.ok) throw new QboError("QuickBooks refused the change.", await refusalCode(res), intuitTid(res));
    let customer: unknown;
    try { customer = ((await res.json()) as { Customer?: unknown } | null)?.Customer; } catch { throw gaveUp() ? timedOut() : new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer"); }
    if (typeof customer !== "object" || customer === null || Array.isArray(customer)) throw new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer");
    return customer as Record<string, unknown>;
  }
}

/* ---- The second write: a parent's own sign-in email (src/lib/parents/email-change.ts). ----
   QuickBooks is the only home of a sign-in address (parents spec, decision 6), so a parent's change of address is
   written there first, and the portal follows from QuickBooks' answer. Everything above is the first write's and is
   left as it was; this block adds the second beside it. */

/**
 * The email update, exactly as it is sent, and the Fault codes its caller relies on. NOT YET TRIED AGAINST A REAL
 * QUICKBOOKS COMPANY, like CUSTOMER_UPDATE: it follows Intuit's documentation as remembered. The owner's sandbox
 * check must confirm, with `minorversion` 75:
 *   1. `POST /v3/company/<realm>/customer` with `{ Id, SyncToken, sparse: true, PrimaryEmailAddr: { Address } }`
 *      answers 200 with `{ Customer: {...} }` and raises SyncToken;
 *   2. that it changes the email field and nothing else: DisplayName, the phone, BillAddr, ParentRef, CustomerTypeRef
 *      and Active are as they were, and on a customer with sub-customers, theirs are untouched (QuickBooks copies a
 *      family's details onto new sub-customers in its own screens: an update must not);
 *   3. that a field holding several addresses (`a@x.org, b@x.org`, with commas, semicolons or spaces) is kept exactly
 *      as sent, and read back the same way;
 *   4. HOW LONG A FIELD QUICKBOOKS TAKES. Intuit's documentation gives 100 characters; the portal sends no field
 *      longer than `maxLength` until the check says otherwise, and the parent is asked to go to the club. If QuickBooks
 *      takes more, raise `maxLength` here and EMAIL_FIELD_MAX in src/lib/parents/email-field.ts together; if a longer
 *      one is refused, note the code it gives;
 *   5. an update with an old SyncToken answers HTTP 400 with `Fault.Error[0].code` "5010" (`faults.stale`) and
 *      changes nothing;
 *   6. a value QuickBooks will not take (a field that isn't addresses, say `not an address`) answers HTTP 400 with a
 *      code that `faults.validation` matches (2xxx, or 6000), and changes nothing.
 * Don't change the body without trying the new one in the sandbox first, and tests/helpers/qbo-stub.ts with it.
 */
export const EMAIL_UPDATE = {
  /** The same address as CUSTOMER_UPDATE: `sparse: true` with an Id and a SyncToken makes it an update of the one field sent. */
  path: "customer",
  body: (customerId: string, syncToken: string, field: string) => ({
    Id: customerId, SyncToken: syncToken, sparse: true, PrimaryEmailAddr: { Address: field },
  }),
  faults: { stale: "5010", validation: /^(2\d{3}|6000)$/ },
  /** The longest field sent (point 4 above). */
  maxLength: 100,
} as const;

/**
 * Changes one customer's email field to `field`, the whole field as it is to be, the other addresses in it included:
 * the only other request this module sends to the QuickBooks API that is not a GET. Built as qboUpdateCustomerContact
 * is, for the same reasons: `syncToken` is the version just read, so a record that has moved on since is refused
 * (`fault_5010`) and nothing is overwritten; it refuses at once when only an Admin can fix the connection, sends nothing
 * to a company other than `o.realmId`, never waits in line for the connection row (accessTokenForPage), and is sent
 * once more only after a 401. After a timeout or a 5xx the change may have been made, and is never sent again here.
 * A failure to get a token is marked NO_TOKEN (nothing was changed); a 4xx is QuickBooks' refusal (nothing was changed).
 *
 * `customerId` is the caller's to get right: it comes from the session's own roster record, never from a request.
 */
export async function qboUpdateCustomerEmail(customerId: string, syncToken: string, field: string, o: QboWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(customerId) || !/^\d{1,20}$/.test(syncToken)) throw new QboError("That isn't a QuickBooks customer.", "bad_id");
  if (typeof field !== "string" || !field.trim() || field.length > EMAIL_UPDATE.maxLength) throw new QboError("That email field can't be sent.", "bad_field");
  requireRequestId(o);
  await refuseWhenOnlyAnAdminCanFixIt();
  const body = JSON.stringify(EMAIL_UPDATE.body(customerId, syncToken, field));
  let force = false, refreshed = false;
  for (;;) {
    const a = await within(accessTokenForPage(force), o.signal).catch((e: unknown) => { throw e instanceof QboError ? new QboError(e.message, `${NO_TOKEN}${e.code}`, e.tid) : e; });
    force = false;
    if (a.realmId !== o.realmId) throw new QboError("A different QuickBooks company is connected.", "other_company");
    const url = new URL(`${qboEndpoints().api[a.environment]}/v3/company/${encodeURIComponent(a.realmId)}/${EMAIL_UPDATE.path}`);
    url.searchParams.set("minorversion", QBO_MINOR_VERSION);
    url.searchParams.set("requestid", o.requestId);
    const timeout = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
    const gaveUp = () => timeout.aborted || o.signal?.aborted === true;
    let res: Response;
    try {
      res = await counted({ environment: a.environment, kind: "write", reason: o.reason }, () =>
        fetch(url, { method: "POST", body, headers: { authorization: `Bearer ${a.token}`, accept: "application/json", "content-type": "application/json" },
          signal: o.signal ? AbortSignal.any([timeout, o.signal]) : timeout, redirect: "error" }));
    } catch {
      throw gaveUp() ? timedOut() : new QboError("Couldn't reach QuickBooks.", "unreachable");
    }
    if (res.status === 401 && !refreshed) { // the token was revoked or replaced: refresh once and send it again
      refreshed = true; force = true;
      await res.body?.cancel().catch(() => {});
      continue;
    }
    if (!res.ok) throw new QboError("QuickBooks refused the change.", await refusalCode(res), intuitTid(res));
    let customer: unknown;
    try { customer = ((await res.json()) as { Customer?: unknown } | null)?.Customer; } catch { throw gaveUp() ? timedOut() : new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer"); }
    if (typeof customer !== "object" || customer === null || Array.isArray(customer)) throw new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer");
    return customer as Record<string, unknown>;
  }
}

/* ---- Staff roster writes (v1 spec §6.1): a customer create, and sparse updates of a name, a parent and Active ---- */

/** A new customer as staff ask for it: always a type, and for a student or a parent the family it sits under. */
export type CustomerCreate = {
  name: string; typeQboId: string;
  /** The family a student or parent is made under; null for a family or a flat member. */
  parentQboId: string | null;
  /** A student is billed with its family (BillWithParent); a parent is not. */
  billWithParent: boolean;
  /** A parent's own address; null for everyone else. */
  email: string | null;
};

/**
 * The roster writes, exactly as they are sent. NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY: nobody could reach the
 * sandbox when they were built, so they follow Intuit's documentation as remembered, like CUSTOMER_UPDATE above. They
 * share its address: a body with no Id is a create, and one with an Id, a SyncToken and `sparse: true` an update of the
 * fields sent and nothing else. The owner's sandbox check must confirm, with `minorversion` 75:
 *   1. `create` with `{ DisplayName, CustomerTypeRef: { value } }` answers 200 with `{ Customer }`, and that the customer
 *      it made carries that CustomerTypeRef (that QuickBooks takes a type on a create at all); for a student the same with
 *      `ParentRef`, `Job: true` and `BillWithParent: true`, and for a parent `BillWithParent: false` and
 *      `PrimaryEmailAddr: { Address }`. Also whether QuickBooks copies the family's contact details onto the new
 *      sub-customer (parents spec, Guidance for the club), which the parent's own email must then replace;
 *   2. `rename` (`DisplayName` alone) changes the name and nothing else: not GivenName, FamilyName, the contact details,
 *      the type, the parent or Active; and what it does to FullyQualifiedName and to the names of the sub-customers of a
 *      family that is renamed;
 *   3. `reparent` (`ParentRef`, `Job: true`, `BillWithParent: true`) moves a student under the other family and changes
 *      nothing else, and what happens to its open invoices;
 *   4. `active` with `Active: false` makes the customer inactive (QuickBooks has no delete), and what it does to the
 *      customers under a family made inactive (the portal asks for a roster refresh after one to see), and whether a
 *      customer with an open balance can be made inactive at all: if QuickBooks refuses it, with which code;
 *   5. a DisplayName already used by any customer, vendor or employee answers HTTP 400 with `Fault.Error[0].code` "6240"
 *      (`faults.duplicateName`), and changes nothing;
 *   6. an update with an old SyncToken answers HTTP 400 with "5010" (`faults.stale`), and changes nothing.
 * Don't change a body without trying the new one in the sandbox first, and tests/helpers/qbo-stub.ts must follow it.
 */
export const CUSTOMER_WRITES = {
  path: "customer",
  create: (c: CustomerCreate) => ({
    DisplayName: c.name, CustomerTypeRef: { value: c.typeQboId },
    ...(c.parentQboId !== null ? { ParentRef: { value: c.parentQboId }, Job: true, BillWithParent: c.billWithParent } : {}),
    ...(c.email !== null ? { PrimaryEmailAddr: { Address: c.email } } : {}),
  }),
  rename: (customerId: string, syncToken: string, name: string) => ({ Id: customerId, SyncToken: syncToken, sparse: true, DisplayName: name }),
  reparent: (customerId: string, syncToken: string, parentQboId: string) =>
    ({ Id: customerId, SyncToken: syncToken, sparse: true, ParentRef: { value: parentQboId }, Job: true, BillWithParent: true }),
  active: (customerId: string, syncToken: string, active: boolean) => ({ Id: customerId, SyncToken: syncToken, sparse: true, Active: active }),
  /**
   * `openBalance` and `activeUnder` were seen in the sandbox on 2026-11-17 (the check of the portal's requests): making
   * a customer with an open balance inactive was refused with 6220, and making a family inactive while a customer under
   * it was still active was refused with 800 and taken once they were inactive. Only the codes were kept, not
   * QuickBooks' words; Intuit's error reference could not be read to confirm either meaning.
   */
  faults: { stale: "5010", duplicateName: "6240", openBalance: "6220", activeUnder: "800" },
} as const;

export type QboRosterWriteOptions = QboWriteOptions & {
  /**
   * The worker may wait its turn for the connection row (accessToken()); a staff member pressing a button never does:
   * without it the token comes from accessTokenForPage(), which answers "busy" (token_busy) when the row is held.
   */
  mayWait?: boolean;
};

const badRosterId = () => new QboError("That isn't a QuickBooks customer.", "bad_id");
const isSyncToken = (v: string) => /^\d{1,20}$/.test(v);

/**
 * Sends one roster write and returns the customer as QuickBooks now has it. The one request of the staff roster writes
 * that is not a GET; the four functions below build its body from CUSTOMER_WRITES and nothing else. It fails as
 * qboUpdateCustomerContact() does, with the same codes: NO_TOKEN for a token that couldn't be had (nothing was sent), a
 * 4xx for a refusal (nothing was changed), and a timeout, a lost connection, an unreadable answer or a 5xx when the
 * change may have been made. A 401 is answered by one token refresh and one more try; nothing else is tried twice.
 */
async function sendRosterWrite(payload: Record<string, unknown>, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  requireRequestId(o);
  await refuseWhenOnlyAnAdminCanFixIt();
  const body = JSON.stringify(payload);
  let force = false, refreshed = false;
  for (;;) {
    const token = o.mayWait ? accessToken({ force }) : accessTokenForPage(force);
    const a = await within(token, o.signal).catch((e: unknown) => { throw e instanceof QboError ? new QboError(e.message, `${NO_TOKEN}${e.code}`, e.tid) : e; });
    force = false;
    if (a.realmId !== o.realmId) throw new QboError("A different QuickBooks company is connected.", "other_company");
    const url = new URL(`${qboEndpoints().api[a.environment]}/v3/company/${encodeURIComponent(a.realmId)}/${CUSTOMER_WRITES.path}`);
    url.searchParams.set("minorversion", QBO_MINOR_VERSION);
    url.searchParams.set("requestid", o.requestId);
    const timeout = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
    const gaveUp = () => timeout.aborted || o.signal?.aborted === true;
    let res: Response;
    try {
      res = await counted({ environment: a.environment, kind: "write", reason: o.reason }, () =>
        fetch(url, { method: "POST", body, headers: { authorization: `Bearer ${a.token}`, accept: "application/json", "content-type": "application/json" },
          signal: o.signal ? AbortSignal.any([timeout, o.signal]) : timeout, redirect: "error" }));
    } catch {
      throw gaveUp() ? timedOut() : new QboError("Couldn't reach QuickBooks.", "unreachable");
    }
    if (res.status === 401 && !refreshed) {
      refreshed = true; force = true;
      await res.body?.cancel().catch(() => {});
      continue;
    }
    if (!res.ok) throw new QboError("QuickBooks refused the change.", await refusalCode(res), intuitTid(res));
    let customer: unknown;
    try { customer = ((await res.json()) as { Customer?: unknown } | null)?.Customer; } catch { throw gaveUp() ? timedOut() : new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer"); }
    if (typeof customer !== "object" || customer === null || Array.isArray(customer)) throw new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer");
    return customer as Record<string, unknown>;
  }
}

/** Makes a customer: a family or member with its type, or a student or parent of that type under its family. */
export async function qboCreateCustomer(c: CustomerCreate, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(c.typeQboId) || (c.parentQboId !== null && !isQboId(c.parentQboId))) throw badRosterId();
  return sendRosterWrite(CUSTOMER_WRITES.create(c), o);
}

/** Changes one customer's DisplayName, from the version the staff member was shown. */
export async function qboRenameCustomer(customerId: string, syncToken: string, name: string, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(customerId) || !isSyncToken(syncToken)) throw badRosterId();
  return sendRosterWrite(CUSTOMER_WRITES.rename(customerId, syncToken, name), o);
}

/** Puts a student under another family, billed with it, from the version the staff member was shown. */
export async function qboMoveCustomer(customerId: string, syncToken: string, parentQboId: string, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(customerId) || !isQboId(parentQboId) || !isSyncToken(syncToken)) throw badRosterId();
  return sendRosterWrite(CUSTOMER_WRITES.reparent(customerId, syncToken, parentQboId), o);
}

/** Makes one customer inactive, or active (QuickBooks has no delete), from the version the staff member was shown. */
export async function qboSetCustomerActive(customerId: string, syncToken: string, active: boolean, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(customerId) || !isSyncToken(syncToken)) throw badRosterId();
  return sendRosterWrite(CUSTOMER_WRITES.active(customerId, syncToken, active), o);
}

/* ---- The only invoices the portal writes: volunteer buy-outs (v1 spec §11.5, src/plugins/quickbooks/buyouts/writes.ts) ----
   A guardian who pays instead of volunteering is billed by an invoice the portal makes, and the portal voids it again
   when they switch back before paying. These are the first writes that don't go to the customer endpoint: both are
   POSTs to the invoice endpoint (`INVOICE_WRITES.path`), sent by their own private sender below. Everything above is
   left as it was. */

/** One buy-out's invoice as it is asked for: one line, the item, how many units at what price, for one customer. */
export type InvoiceCreate = {
  customerQboId: string; itemQboId: string;
  /** Whole shifts or hours still owed, at least 1. */
  units: number;
  /** The price of one, in cents. */
  unitCents: number;
  /** The portal's own buy-out id (a uuid): written into the invoice's private note so the portal can find it again. */
  buyoutId: string;
  /**
   * A bill-to email address (`BillEmail`), sent only when given, with `EmailStatus` still NotSet so nothing is emailed.
   * A buy-out gives the sign-in address of the guardian who chose it, kept with its queued create (the owner's decision
   * of 2026-11-17, point 2 below); the check of the portal's requests gives its own at example.com (its Pay link probe).
   */
  billEmail?: string;
};

/**
 * One store order's invoice as it is asked for (the store spec, slice P3): a line per order line, each the QuickBooks
 * product its item sells to, how many at what price, and the line's words, for the family's own customer; the order's
 * id in the private note, so the portal can find it again; and the ordering guardian's sign-in address as the bill-to,
 * which gives the invoice its Pay online link (as a buy-out's does), with `EmailStatus` still NotSet so nothing is emailed.
 */
export type StoreInvoiceCreate = {
  customerQboId: string;
  lines: readonly { itemQboId: string; quantity: number; unitCents: number; description: string }[];
  /** What the order's discount code took off, in cents, and the code's word (issue #467). Left out for an order with none. */
  discount?: { cents: number; description: string };
  /** The portal's own order id (a uuid). */
  orderId: string;
  billEmail: string;
  /** Where a shipped order goes, so QuickBooks can work out its sales tax by it; left out of an order to pick up. */
  shipTo?: StoreShipTo;
};
/** A US address as a store invoice carries it (`ShipAddr`): never the name on the parcel. */
export type StoreShipTo = { line1: string; line2?: string; city: string; state: string; zip: string };

/** One bill's invoice as it is asked for (the billing spec, slice B2): what BillWrite in src/lib/db/schema.ts holds. */
export type BillInvoiceCreate = { customerQboId: string; itemQboId: string; amountCents: number; dueOn: string; billedOn: string; billId: string; billEmail?: string };

/** A count of cents as QuickBooks writes an amount: dollars, as a number with at most two decimals. The one place cents leave the portal. */
const qboAmount = (cents: number): number => cents / 100;

/**
 * The buy-out invoice writes, exactly as they are sent. Built from Intuit's documentation as remembered, like
 * CUSTOMER_UPDATE above, and since tried against an Intuit sandbox company by the check of the portal's requests (run
 * twice on 2026-11-17; the second time every request answered as expected), not yet against a club's own books.
 * Unlike every write before them they go to the invoice endpoint. The owner's sandbox check confirms, with
 * `minorversion` 75:
 *   1. `create`: `POST /v3/company/<realm>/invoice` with `{ CustomerRef: { value }, Line: [{ DetailType:
 *      "SalesItemLineDetail", Amount, SalesItemLineDetail: { ItemRef: { value }, Qty, UnitPrice } }], PrivateNote,
 *      AllowOnlineACHPayment: true, EmailStatus: "NotSet" }` answers 200 with `{ Invoice }` holding `Id`, `SyncToken`,
 *      `TotalAmt` and `Balance` equal to the amount; and that the invoice lands on that customer (a student's own
 *      sub-customer for a per-student requirement, billed with the family) with that item, quantity and amount;
 *   2. that it carries an `InvoiceLink` when read back with `include=invoiceLink` (INVOICE_QUERIES), so it gets a Pay
 *      button, and which flags turn online payment on: the owner's books send invoices with online ACH on
 *      (`AllowOnlineACHPayment`); say whether `AllowOnlineCreditCardPayment` or `AllowOnlinePayment` is wanted too.
 *      SEEN IN THE SANDBOX ON 2026-11-17: the invoice made exactly as this create makes it came back with no
 *      `InvoiceLink`, while 8 other invoices of the same company carried one. Not confirmed from Intuit's reference
 *      (which could not be read): a link is said elsewhere to be made only for an invoice with online payment on and a
 *      customer email (`BillEmail`). The check's Pay link probe makes a second invoice with `billEmail` to find out.
 *      SEEN IN THE SANDBOX ON 2026-11-17, on the check's second run: the invoice made without `BillEmail` came back
 *      with no `InvoiceLink`, and the one made with it came back with one, its `EmailStatus` still NotSet. The owner
 *      then decided that a buy-out invoice carries, as `BillEmail`, the sign-in address of the guardian who chose it
 *      (src/plugins/quickbooks/buyouts/writes.ts). Which online-payment flags are needed beyond ACH is still not tried;
 *   3. that QuickBooks sends no email for it (`EmailStatus: "NotSet"`, even with a `BillEmail`, as the sandbox kept it
 *      on 2026-11-17; and the portal never calls `/invoice/<id>/send`);
 *   4. how the due date is set when none is sent: the customer's terms, the company's default, or the day it is made;
 *   5. that `PrivateNote` (`notePrefix` and the buy-out's uuid) is kept as sent and comes back in the invoice queries:
 *      that is how a create whose answer was lost is found again (src/plugins/quickbooks/buyouts/writes.ts);
 *   6. `void`: `POST /v3/company/<realm>/invoice?operation=void` with `{ Id, SyncToken }` answers 200 with `{ Invoice }`,
 *      its `TotalAmt` and `Balance` now 0, and the invoice queries still return it that way (a voided invoice has a total
 *      of zero: that is how the portal tells it from a paid one); and that a paid or part-paid invoice is refused, and
 *      with which code (the portal never asks: it reads the invoice first and voids only one with nothing paid on it);
 *   7. the Fault codes: an old SyncToken on a void is "5010" (`faults.stale`); an item or a customer that is inactive
 *      or gone, and an amount QuickBooks won't take, answer HTTP 400 with a code to note here.
 * Don't change a body without trying the new one in the sandbox first, and tests/helpers/qbo-stub.ts must follow it.
 */
export const INVOICE_WRITES = {
  path: "invoice",
  create: (c: InvoiceCreate) => ({
    CustomerRef: { value: c.customerQboId },
    Line: [{ DetailType: "SalesItemLineDetail", Amount: qboAmount(c.units * c.unitCents), SalesItemLineDetail: { ItemRef: { value: c.itemQboId }, Qty: c.units, UnitPrice: qboAmount(c.unitCents) } }],
    PrivateNote: `Booster Rocket buy-out ${c.buyoutId}`,
    AllowOnlineACHPayment: true, EmailStatus: "NotSet",
    BillEmail: c.billEmail === undefined ? undefined : { Address: c.billEmail },
  }),
  /**
   * A store order's invoice (slice P3), NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY: the check of the portal's
   * requests makes one with two lines (`store_invoice_create`, src/plugins/quickbooks/sandbox-check/run.ts), to confirm
   * that each line keeps its product, quantity, price and words, that `TotalAmt` is their sum before any sales tax
   * QuickBooks adds, and that `AllowOnlineCreditCardPayment` beside ACH is taken and gives the Pay online link.
   * A shipped order's (the shipping spec, slice H4) has shipping as its last line and `ShipAddr`, read from Intuit's
   * invoice reference on 2026-12-24 (state as two letters, country as "USA", as its samples write them) and not tried
   * either. No line carries a tax code and no `ShipFromAddr` is sent.
   *
   * An order with a discount code carries one more line, last: an amount off the whole invoice (issue #467), NOT YET
   * TRIED EITHER: the check makes one (`store_invoice_discount`). Intuit's pages (read 2026-12-24) show the line last
   * and with a percentage alone, and a forum report has QuickBooks ignore the amount, so an order with a code never
   * takes an invoice whose total isn't its own (src/plugins/quickbooks/store/writes.ts). No account is named, so
   * QuickBooks uses the company's own, and nothing is said of `ApplyTaxAfterDiscount`, which leaves tax to QuickBooks.
   */
  storeCreate: (c: StoreInvoiceCreate) => ({
    CustomerRef: { value: c.customerQboId },
    Line: [...c.lines.map((l) => ({ DetailType: "SalesItemLineDetail", Amount: qboAmount(l.quantity * l.unitCents), Description: l.description,
      SalesItemLineDetail: { ItemRef: { value: l.itemQboId }, Qty: l.quantity, UnitPrice: qboAmount(l.unitCents) } })),
    ...(c.discount ? [{ DetailType: "DiscountLineDetail", Amount: qboAmount(c.discount.cents), Description: c.discount.description, DiscountLineDetail: { PercentBased: false } }] : [])],
    PrivateNote: `Boosters Rocket store order ${c.orderId}`,
    AllowOnlineACHPayment: true, AllowOnlineCreditCardPayment: true, EmailStatus: "NotSet",
    BillEmail: { Address: c.billEmail },
    ShipAddr: c.shipTo === undefined ? undefined : { Line1: c.shipTo.line1, Line2: c.shipTo.line2, City: c.shipTo.city, CountrySubDivisionCode: c.shipTo.state, PostalCode: c.shipTo.zip, Country: "USA" },
  }),
  /**
   * A bill's invoice (the billing spec, slice B2), NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY. From Intuit's own
   * pages, read on 2026-12-24 (developer.intuit.com, the Invoice reference and "Create basic invoices"); the check of the
   * portal's requests makes one (`bill_invoice_create`) to confirm, with `minorversion` 75:
   *   1. `DueDate` comes back as sent. The page says only what happens without one (the terms' days after the
   *      transaction date), never that one sent is kept;
   *   2. `TxnDate` comes back as sent, the club's day; without one QuickBooks uses its own server's;
   *   3. `InvoiceLink` comes back: "generated only for invoices with online payment enabled and having a valid customer
   *      email address". Both `AllowOnline...` flags are true when left out, where the company allows them, so a card
   *      payment is refused by name: bank payment only, as a buy-out's;
   *   4. `EmailStatus` stays NotSet and nothing is emailed. The page says invoices "are automatically sent to the
   *      customer" for a US company that takes online payments and has turned on "Automatically send imported invoices"
   *      (Account Settings, Sales): the portal can't see or stop that setting, so the runbook has a person look at it;
   *   5. an inactive customer or product answers with a Fault, code "2500".
   */
  billCreate: (c: BillInvoiceCreate) => ({
    CustomerRef: { value: c.customerQboId },
    Line: [{ DetailType: "SalesItemLineDetail", Amount: qboAmount(c.amountCents), SalesItemLineDetail: { ItemRef: { value: c.itemQboId }, Qty: 1, UnitPrice: qboAmount(c.amountCents) } }],
    TxnDate: c.billedOn, DueDate: c.dueOn,
    PrivateNote: `Boosters Rocket bill ${c.billId}`,
    AllowOnlineACHPayment: true, AllowOnlineCreditCardPayment: false, EmailStatus: "NotSet",
    BillEmail: c.billEmail === undefined ? undefined : { Address: c.billEmail },
  }),
  void: (invoiceId: string, syncToken: string) => ({ Id: invoiceId, SyncToken: syncToken }),
  /** The query parameter that makes a POST of `void`'s body a void (`operation=void`). */
  voidOperation: "void",
  /** What the private note starts with; the buy-out's id follows it. */
  notePrefix: "Booster Rocket buy-out ",
  /** What a store order's private note starts with; the order's id follows it. */
  storeNotePrefix: "Boosters Rocket store order ",
  /** What a bill's private note starts with; the bill's id follows it. */
  billNotePrefix: "Boosters Rocket bill ",
  faults: { stale: "5010" },
} as const;

const badInvoiceId = () => new QboError("That isn't a QuickBooks record.", "bad_id");
const isUuidText = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/**
 * Sends one buy-out invoice write and returns the invoice as QuickBooks now has it. The one request of the buy-out
 * writes that is not a GET; the two functions below build its body from INVOICE_WRITES and nothing else, and `voiding`
 * adds `operation=void` from there. It fails as sendRosterWrite() does, with the same codes: NO_TOKEN for a token that
 * couldn't be had (nothing was sent), a 4xx for a refusal (nothing was changed), and a timeout, a lost connection, an
 * unreadable answer or a 5xx when the invoice may have been made or voided. It refuses at once when only an Admin can
 * fix the connection, sends nothing to a company other than `o.realmId`, and waits for the connection row only with
 * `mayWait` (the worker). A 401 is answered by one token refresh and one more try; nothing else is tried twice.
 */
async function sendInvoiceWrite(payload: Record<string, unknown>, voiding: boolean, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  requireRequestId(o);
  await refuseWhenOnlyAnAdminCanFixIt();
  const body = JSON.stringify(payload);
  let force = false, refreshed = false;
  for (;;) {
    const token = o.mayWait ? accessToken({ force }) : accessTokenForPage(force);
    const a = await within(token, o.signal).catch((e: unknown) => { throw e instanceof QboError ? new QboError(e.message, `${NO_TOKEN}${e.code}`, e.tid) : e; });
    force = false;
    if (a.realmId !== o.realmId) throw new QboError("A different QuickBooks company is connected.", "other_company");
    const url = new URL(`${qboEndpoints().api[a.environment]}/v3/company/${encodeURIComponent(a.realmId)}/${INVOICE_WRITES.path}`);
    url.searchParams.set("minorversion", QBO_MINOR_VERSION);
    url.searchParams.set("requestid", o.requestId);
    if (voiding) url.searchParams.set("operation", INVOICE_WRITES.voidOperation);
    const timeout = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
    const gaveUp = () => timeout.aborted || o.signal?.aborted === true;
    let res: Response;
    try {
      res = await counted({ environment: a.environment, kind: "write", reason: o.reason }, () =>
        fetch(url, { method: "POST", body, headers: { authorization: `Bearer ${a.token}`, accept: "application/json", "content-type": "application/json" },
          signal: o.signal ? AbortSignal.any([timeout, o.signal]) : timeout, redirect: "error" }));
    } catch {
      throw gaveUp() ? timedOut() : new QboError("Couldn't reach QuickBooks.", "unreachable");
    }
    if (res.status === 401 && !refreshed) {
      refreshed = true; force = true;
      await res.body?.cancel().catch(() => {});
      continue;
    }
    if (!res.ok) throw new QboError("QuickBooks refused the change.", await refusalCode(res), intuitTid(res));
    let invoice: unknown;
    try { invoice = ((await res.json()) as { Invoice?: unknown } | null)?.Invoice; } catch { throw gaveUp() ? timedOut() : new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer"); }
    if (typeof invoice !== "object" || invoice === null || Array.isArray(invoice)) throw new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer");
    return invoice as Record<string, unknown>;
  }
}

/** Makes one buy-out's invoice: one line of the item, for the customer, carrying the buy-out's id in its private note. */
export async function qboCreateInvoice(c: InvoiceCreate, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(c.customerQboId) || !isQboId(c.itemQboId) || !isUuidText(c.buyoutId)) throw badInvoiceId();
  if (!Number.isSafeInteger(c.units) || c.units < 1 || c.units > 1000 || !Number.isSafeInteger(c.unitCents) || c.unitCents < 1 || c.unitCents > 10_000_000) throw new QboError("That amount can't be sent.", "bad_amount");
  if (c.billEmail !== undefined && (typeof c.billEmail !== "string" || c.billEmail.length > 100 || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(c.billEmail))) throw new QboError("That email address can't be sent.", "bad_email");
  return sendInvoiceWrite(INVOICE_WRITES.create(c), false, o);
}

/** An address QuickBooks can take as an invoice's bill-to: one address, of 100 characters at most. */
export const isBillEmail = (v: unknown): v is string => typeof v === "string" && v.length <= 100 && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(v);
/** The most one bill may ask for: $10,000.00, so a slip of the finger is caught (the billing spec, section 6). */
export const BILL_MAX_CENTS = 1_000_000;
/** Makes one bill's invoice (the billing spec, slice B2): one line of the product, due on the day staff chose, carrying the bill's id in its private note. */
export async function qboCreateBillInvoice(c: BillInvoiceCreate, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(c.customerQboId) || !isQboId(c.itemQboId) || !isUuidText(c.billId)) throw badInvoiceId();
  if (!Number.isSafeInteger(c.amountCents) || c.amountCents < 1 || c.amountCents > BILL_MAX_CENTS) throw new QboError("That amount can't be sent.", "bad_amount");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.dueOn) || !/^\d{4}-\d{2}-\d{2}$/.test(c.billedOn)) throw new QboError("That date can't be sent.", "bad_date");
  if (c.billEmail !== undefined && !isBillEmail(c.billEmail)) throw new QboError("That email address can't be sent.", "bad_email");
  return sendInvoiceWrite(INVOICE_WRITES.billCreate(c), false, o);
}

/** The most lines one store invoice carries: a full bag's (MAX_BAG_LINES, src/lib/store/rules.ts) and shipping. */
const STORE_LINES_MAX = 31;
/** The fields an address may be sent with, as the order's own row holds them (`store_order_address`). */
const shipToHolds = (a: StoreShipTo) => [a.line1, a.city].every((v) => typeof v === "string" && v.length >= 1 && v.length <= 100)
  && (a.line2 === undefined || (a.line2.length >= 1 && a.line2.length <= 100)) && /^[A-Z]{2}$/.test(a.state) && /^\d{5}(-\d{4})?$/.test(a.zip);
/** Makes one store order's invoice: a line per order line, for the family's customer, carrying the order's id in its private note. */
export async function qboCreateStoreInvoice(c: StoreInvoiceCreate, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(c.customerQboId) || !isUuidText(c.orderId) || c.lines.length < 1 || c.lines.length > STORE_LINES_MAX || !c.lines.every((l) => isQboId(l.itemQboId))) throw badInvoiceId();
  if (!c.lines.every((l) => Number.isSafeInteger(l.quantity) && l.quantity >= 1 && l.quantity <= 20 && Number.isSafeInteger(l.unitCents) && l.unitCents >= 0 && l.unitCents <= 10_000_000
    && typeof l.description === "string" && l.description.length >= 1 && l.description.length <= 400)) throw new QboError("That amount can't be sent.", "bad_amount");
  if (c.discount !== undefined && !(Number.isSafeInteger(c.discount.cents) && c.discount.cents > 0 && c.lines.reduce((n, l) => n + l.quantity * l.unitCents, 0) - c.discount.cents >= LEAST_PAID_CENTS
    && typeof c.discount.description === "string" && c.discount.description.length >= 1 && c.discount.description.length <= 400)) throw new QboError("That amount can't be sent.", "bad_amount");
  if (typeof c.billEmail !== "string" || c.billEmail.length > 100 || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(c.billEmail)) throw new QboError("That email address can't be sent.", "bad_email");
  if (c.shipTo !== undefined && !shipToHolds(c.shipTo)) throw new QboError("That address can't be sent.", "bad_address");
  return sendInvoiceWrite(INVOICE_WRITES.storeCreate(c), false, o);
}

/** Voids one invoice, from the version just read: QuickBooks keeps it, with nothing to pay. */
export async function qboVoidInvoice(invoiceId: string, syncToken: string, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(invoiceId) || !isSyncToken(syncToken)) throw badInvoiceId();
  return sendInvoiceWrite(INVOICE_WRITES.void(invoiceId, syncToken), true, o);
}

/* ---- The store's QuickBooks items (the store spec's section 9, slice Q1) ----
   With the club's store in QuickBooks, its items are QuickBooks' own products and services. Staff who manage store
   items can make a new one from the portal: the one write to the item endpoint, sent by its own private sender below,
   and two reads for its form, the accounts its sales may go to and whether the company counts stock and taxes sales. */

/**
 * The accounts query, exactly as it is sent: the active accounts a new item's sales and, for an item QuickBooks counts,
 * its stock and cost may go to. NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY. The owner's sandbox check must
 * confirm, with `minorversion` 75, that `AccountType` takes these three values in an `in` list and that each row
 * carries `Id`, `Name`, `AccountType` and `Active`. Fixed text: nothing a person typed goes into it.
 */
export const ACCOUNT_QUERY = (start: number) =>
  `select * from Account where AccountType in ('Income', 'Cost of Goods Sold', 'Other Current Asset') and Active = true orderby Id startposition ${start} maxresults ${QBO_PAGE}`;

/**
 * Some items, or some accounts, by id, exactly as it is sent: the counts of the counted items in one bag, just before
 * its order is taken, and the accounts a new item names, just before it is sent. NOT YET TRIED AGAINST A REAL QUICKBOOKS
 * COMPANY: the sandbox check must confirm, with `minorversion` 75, that `Id in ('1','2')` is accepted for both and
 * answers active rows only. The ids are digits, checked before any query text is built.
 */
export const BY_ID_QUERY = (entity: "Item" | "Account", ids: readonly string[]) => `select * from ${entity} where Id in (${ids.map((id) => `'${id}'`).join(", ")}) startposition 1 maxresults ${QBO_PAGE}`;
/** The most a by-id read names: a bag's lines (MAX_BAG_LINES). */
const BY_ID_MAX = 30;
async function byId(entity: "Item" | "Account", ids: readonly string[], o: QboGetOptions): Promise<Record<string, unknown>[]> {
  if (ids.length === 0 || ids.length > BY_ID_MAX || !ids.every(isQboId)) throw new QboError("That isn't a QuickBooks record.", "bad_id");
  return strictRowsOf(await qboGet("query", { query: BY_ID_QUERY(entity, ids) }, o), entity);
}
/** These products and services, in one read: those QuickBooks still has active. */
export const qboItemsById = (ids: readonly string[], o: QboGetOptions) => byId("Item", ids, o);
/**
 * The items of one exact name, active or not (QuickBooks keeps names unique among both), in one read: whether a create
 * whose answer was lost was made. NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY. The name is one the portal would send
 * (isItemName(): no line break, at most 100 characters), its backslashes and quotes escaped as the query language asks,
 * so nothing in it can end the text it is in.
 */
export const ITEM_NAMED_QUERY = (name: string) => `select * from Item where Name = '${name.replace(/[\\']/g, "\\$&")}' and Active in (true, false) startposition 1 maxresults 10`;
export async function qboItemsNamed(name: string, o: QboGetOptions): Promise<Record<string, unknown>[]> {
  if (!isItemName(name)) throw new QboError("That item can't be looked for.", "bad_item");
  return strictRowsOf(await qboGet("query", { query: ITEM_NAMED_QUERY(name) }, o), "Item");
}
/**
 * One item by its id, active or not, in one read: how it stands before it is made inactive or active again. NOT YET
 * TRIED AGAINST A REAL QUICKBOOKS COMPANY: the sandbox check must confirm, with `minorversion` 75, that `Id` and
 * `Active in (true, false)` go together, and that an inactive item answers with `Active: false`. The id is digits.
 */
export const ITEM_ANY_QUERY = (id: string) => `select * from Item where Id = '${id}' and Active in (true, false) startposition 1 maxresults 1`;
export async function qboItemActiveOrNot(id: string, o: QboGetOptions): Promise<Record<string, unknown> | undefined> {
  if (!isQboId(id)) throw new QboError("That isn't a QuickBooks record.", "bad_id");
  return strictRowsOf(await qboGet("query", { query: ITEM_ANY_QUERY(id) }, o), "Item")[0];
}
/** These accounts, in one read: those QuickBooks still has active. */
export const qboAccountsById = (ids: readonly string[], o: QboGetOptions) => byId("Account", ids, o);

/** The accounts a store item may name, a page at a time, read strictly. */
export async function qboAccounts(o: QboGetOptions): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let start = 1; ; start += QBO_PAGE) {
    const page = strictRowsOf(await qboGet("query", { query: ACCOUNT_QUERY(start) }, o), "Account");
    out.push(...page);
    if (page.length < QBO_PAGE) return out;
  }
}

/**
 * The company's preferences (`GET /v3/company/<realm>/preferences`): whether it counts stock
 * (`ProductAndServicesPrefs.QuantityOnHand`, QuickBooks Plus and Advanced) and taxes sales (`TaxPrefs.UsingSalesTax`).
 * NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY: the sandbox check must confirm both fields' names.
 */
export async function qboPreferences(o: QboGetOptions): Promise<Record<string, unknown>> {
  const body = await qboGet("preferences", {}, o);
  const prefs = isPlainObject(body) ? body.Preferences : null;
  if (!isPlainObject(prefs)) throw badAnswer();
  return prefs;
}

/** A new store item as it is asked for: its words, kind, price, income account and sales tax, and for a counted product its count. */
export type ItemCreate = {
  name: string; type: "Service" | "NonInventory" | "Inventory"; priceCents: number; description: string; incomeAccountQboId: string; taxable: boolean;
  inventory: { qtyOnHand: number; startDate: string; assetAccountQboId: string; expenseAccountQboId: string } | null;
};

/** A change to an item: only the fields to change. */
export type ItemUpdate = { name?: string; priceCents?: number; description?: string; taxable?: boolean };

/**
 * The item writes, exactly as they are sent. Built from Intuit's documentation of the Item entity, NOT YET TRIED AGAINST A
 * REAL QUICKBOOKS COMPANY. The owner's sandbox check must confirm, with `minorversion` 75:
 *   1. `POST /v3/company/<realm>/item` with `{ Name, Type, UnitPrice, Description, IncomeAccountRef: { value }, Taxable }`
 *      answers 200 with `{ Item }` holding `Id`, `Name`, `Type`, `UnitPrice`, `Taxable` and `Active: true`, for `Service`
 *      and `NonInventory`;
 *   2. that an `Inventory` item also takes `TrackQtyOnHand: true`, `QtyOnHand`, `InvStartDate` (YYYY-MM-DD),
 *      `AssetAccountRef` and `ExpenseAccountRef`, and is refused by a company that doesn't count stock;
 *   3. that a name already taken by any item, active or not, is refused with Fault "6240" (`faults.duplicateName`);
 *   4. that `Taxable` false makes the item's invoice lines untaxed in a company with automated sales tax.
 * And of the update (2026-12-22-quickbooks-item-changes-design.md, slice I1), at the same address, NOT YET TRIED either:
 *   5. that `{ Id, SyncToken, sparse: true }` with some of `Name`, `UnitPrice`, `Description` and `Taxable` answers 200
 *      with the whole `{ Item }`, changes those fields and no other (the income account and an Inventory item's count and
 *      accounts among them), and raises `SyncToken`; and that `Description: ""` empties it;
 *   6. that an old `SyncToken` is refused with Fault "5010" (`faults.stale`) and changes nothing;
 *   7. that a name another item has is refused with "6240", as a create's is.
 * And of making one inactive or active again (slice I2), at the same address, NOT YET TRIED either:
 *   8. that `{ Id, SyncToken, sparse: true, Active: false }` answers 200 with `{ Item }` holding `Active: false`, and
 *      `Active: true` the same way makes it active again, with its price, accounts and sales tax as they were;
 *   9. what its `Name` reads while it is inactive and once it is active again (QuickBooks adds " (deleted)" to an
 *      inactive customer's);
 *  10. that a counted item at 0 can be made inactive with no stock adjustment written.
 * Don't change a body without trying the new one in the sandbox first, and tests/helpers/qbo-stub.ts must follow it.
 */
export const ITEM_WRITES = {
  path: "item",
  create: (c: ItemCreate) => ({
    Name: c.name, Type: c.type, UnitPrice: qboAmount(c.priceCents), Description: c.description === "" ? undefined : c.description,
    IncomeAccountRef: { value: c.incomeAccountQboId }, Taxable: c.taxable,
    ...(c.inventory === null ? {} : { TrackQtyOnHand: true, QtyOnHand: c.inventory.qtyOnHand, InvStartDate: c.inventory.startDate,
      AssetAccountRef: { value: c.inventory.assetAccountQboId }, ExpenseAccountRef: { value: c.inventory.expenseAccountQboId } }),
  }),
  /** Only the fields given: one left out isn't in the body, so QuickBooks keeps it. An empty description is sent, to empty it. */
  update: (itemId: string, syncToken: string, c: ItemUpdate) => ({
    Id: itemId, SyncToken: syncToken, sparse: true, Name: c.name, UnitPrice: c.priceCents === undefined ? undefined : qboAmount(c.priceCents),
    Description: c.description, Taxable: c.taxable,
  }),
  /** Made inactive (retired) or active again (brought back), and nothing else of it. */
  active: (itemId: string, syncToken: string, active: boolean) => ({ Id: itemId, SyncToken: syncToken, sparse: true, Active: active }),
  faults: { duplicateName: "6240", stale: "5010" },
} as const;

/**
 * Sends the item write and returns the item as QuickBooks now has it. It fails as the other senders do, with the same
 * codes: NO_TOKEN for a token that couldn't be had (nothing was sent), a 4xx for a refusal (nothing was made), and a
 * timeout, a lost connection, an unreadable answer or a 5xx when the item may have been made. It refuses at once when
 * only an Admin can fix the connection, sends nothing to a company other than `o.realmId`, and waits for the connection
 * row only with `mayWait` (the worker). A 401 is answered by one token refresh and one more try; nothing else twice.
 */
async function sendItemWrite(payload: Record<string, unknown>, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  requireRequestId(o);
  await refuseWhenOnlyAnAdminCanFixIt();
  const body = JSON.stringify(payload);
  let force = false, refreshed = false;
  for (;;) {
    const token = o.mayWait ? accessToken({ force }) : accessTokenForPage(force);
    const a = await within(token, o.signal).catch((e: unknown) => { throw e instanceof QboError ? new QboError(e.message, `${NO_TOKEN}${e.code}`, e.tid) : e; });
    force = false;
    if (a.realmId !== o.realmId) throw new QboError("A different QuickBooks company is connected.", "other_company");
    const url = new URL(`${qboEndpoints().api[a.environment]}/v3/company/${encodeURIComponent(a.realmId)}/${ITEM_WRITES.path}`);
    url.searchParams.set("minorversion", QBO_MINOR_VERSION);
    url.searchParams.set("requestid", o.requestId);
    const timeout = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
    const gaveUp = () => timeout.aborted || o.signal?.aborted === true;
    let res: Response;
    try {
      res = await counted({ environment: a.environment, kind: "write", reason: o.reason }, () =>
        fetch(url, { method: "POST", body, headers: { authorization: `Bearer ${a.token}`, accept: "application/json", "content-type": "application/json" },
          signal: o.signal ? AbortSignal.any([timeout, o.signal]) : timeout, redirect: "error" }));
    } catch {
      throw gaveUp() ? timedOut() : new QboError("Couldn't reach QuickBooks.", "unreachable");
    }
    if (res.status === 401 && !refreshed) {
      refreshed = true; force = true;
      await res.body?.cancel().catch(() => {});
      continue;
    }
    if (!res.ok) throw new QboError("QuickBooks refused the change.", await refusalCode(res), intuitTid(res));
    let item: unknown;
    try { item = ((await res.json()) as { Item?: unknown } | null)?.Item; } catch { throw gaveUp() ? timedOut() : new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer"); }
    if (!isPlainObject(item)) throw new QboError("QuickBooks sent an answer the portal couldn't read.", "bad_answer");
    return item;
  }
}

/** A store item's name as QuickBooks takes one: 1 to 100 characters, no colon (it parts a category from its items), tab or line break. */
export const isItemName = (v: string): boolean => v.length >= 1 && v.length <= 100 && v === v.trim() && !/[:\t\r\n]/.test(v);

/** Makes one new QuickBooks item for the club's store. */
export async function qboCreateItem(c: ItemCreate, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isItemName(c.name) || !["Service", "NonInventory", "Inventory"].includes(c.type) || !isQboId(c.incomeAccountQboId) || typeof c.taxable !== "boolean"
    || typeof c.description !== "string" || c.description.length > 4000) throw new QboError("That item can't be sent.", "bad_item");
  if (!Number.isSafeInteger(c.priceCents) || c.priceCents < 0 || c.priceCents > 1_000_000) throw new QboError("That amount can't be sent.", "bad_amount");
  if ((c.type === "Inventory") !== (c.inventory !== null)) throw new QboError("That item can't be sent.", "bad_item");
  if (c.inventory && (!isQboId(c.inventory.assetAccountQboId) || !isQboId(c.inventory.expenseAccountQboId) || !/^\d{4}-\d{2}-\d{2}$/.test(c.inventory.startDate)
    || !Number.isSafeInteger(c.inventory.qtyOnHand) || c.inventory.qtyOnHand < 0 || c.inventory.qtyOnHand > 100_000)) throw new QboError("That item can't be sent.", "bad_item");
  return sendItemWrite(ITEM_WRITES.create(c), o);
}

/** Changes some fields of one QuickBooks item, from the version just read, and nothing else on it. */
export async function qboUpdateItem(itemId: string, syncToken: string, c: ItemUpdate, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(itemId) || !isSyncToken(syncToken)) throw new QboError("That item can't be sent.", "bad_id");
  if (Object.values(c).every((v) => v === undefined) || (c.name !== undefined && !isItemName(c.name)) || (c.taxable !== undefined && typeof c.taxable !== "boolean")
    || (c.description !== undefined && (typeof c.description !== "string" || c.description.length > 4000))) throw new QboError("That item can't be sent.", "bad_item");
  if (c.priceCents !== undefined && (!Number.isSafeInteger(c.priceCents) || c.priceCents <= 0 || c.priceCents > 1_000_000)) throw new QboError("That amount can't be sent.", "bad_amount");
  return sendItemWrite(ITEM_WRITES.update(itemId, syncToken, c), o);
}

/** Makes one QuickBooks item inactive, or active again, from the version just read, and changes nothing else on it. */
export async function qboSetItemActive(itemId: string, syncToken: string, active: boolean, o: QboRosterWriteOptions): Promise<Record<string, unknown>> {
  if (!isQboId(itemId) || !isSyncToken(syncToken) || typeof active !== "boolean") throw new QboError("That item can't be sent.", "bad_id");
  return sendItemWrite(ITEM_WRITES.active(itemId, syncToken, active), o);
}
