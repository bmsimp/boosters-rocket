import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { db } from "@/lib/db/client";
import { qboConnection } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";

export type StubCall = { method: string; path: string; query: URLSearchParams; auth: string; body: string };
export type QboStub = {
  base: string; calls: StubCall[];
  customers: Record<string, unknown>[]; types: Record<string, unknown>[]; companyName: string;
  /**
   * Invoices the test sets, each with `CustomerRef: { value }`. An invoice query answers only those of the customers its
   * filter names, in either form the portal sends, and leaves `InvoiceLink` out unless the request has include=invoiceLink.
   * A customer read by id (GET .../customer/<id>) answers the matching row of `customers`, with whatever
   * `BalanceWithJobs` the test gave it.
   */
  invoices: Record<string, unknown>[];
  refuseInQuery: boolean;       // answer an invoice query in the `CustomerRef in (...)` form with HTTP 400
  /**
   * Answer invoice queries with HTTP 200 and this body, which is not the QueryResponse the portal expects (a Fault, an
   * empty object, invoices that aren't a list). `inFormOnly` leaves the one-customer form answering as usual.
   */
  oddInvoiceAnswer: { body: unknown; inFormOnly?: boolean } | null;
  /**
   * Answer the roster's queries with HTTP 200 and a body of the test's choosing: `customers` for a Customer query, `types`
   * for the CustomerType query. A key left out answers as usual. For a 200 that is not a query answer (a Fault, an empty
   * object), and for a well-formed answer that holds no rows (`{ QueryResponse: {} }`) while `customers` holds some.
   */
  oddRosterAnswer: { customers?: unknown; types?: unknown } | null;
  /**
   * The products and services an Item query answers (`select * from Item`), paged like the customers. Like the item
   * query itself, this follows Intuit's documentation and has not been checked against a real company (ITEM_QUERY in
   * src/plugins/quickbooks/connection/client.ts). `oddItemAnswer` answers the Item query with HTTP 200 and that body instead.
   */
  items: Record<string, unknown>[];
  /**
   * The store's QuickBooks items (the store spec's slice Q1), from Intuit's documentation, not checked against a real
   * company (ITEM_WRITES, ACCOUNT_QUERY in src/plugins/quickbooks/connection/client.ts): the accounts an Account query
   * answers, the company's Preferences (null: the preferences read answers 404), and the item create
   * (POST .../item): refused with `itemFault`'s code when set, or with 6240 for a name an item already has (any case);
   * otherwise it adds the item to `items` and answers `{ Item }`, or, with `loseItemAnswer`, makes it and answers 503.
   */
  accounts: Record<string, unknown>[];
  preferences: Record<string, unknown> | null;
  itemFault: string | null;
  loseItemAnswer: boolean;
  /** Run once as an item update arrives, on the item it is for: a change made in QuickBooks between the portal's read and its write. */
  beforeItemUpdate: ((held: Record<string, unknown>) => void) | null;
  /** Fields QuickBooks keeps as these, whatever an item update asked for. */
  itemUpdateKeeps: Record<string, unknown> | null;
  failItems: boolean;           // answer every Item query with HTTP 500
  failAccounts: boolean;        // answer every Account query with HTTP 500
  /** Run while a read of the whole item list is being answered; the rows it gives back are that answer. */
  beforeItemsAnswer: (() => Promise<Record<string, unknown>[]>) | null;
  oddItemAnswer: { body: unknown } | null;
  rateLimitNext: number;        // answer this many API requests, from the next one, with HTTP 429
  failNext: number;             // answer this many API requests, from the next one, with HTTP 500
  apiDelayMs: number;           // wait this long before answering any API request (a slow QuickBooks)
  peakApi: number;              // the most API requests that were being answered at one time
  codes: Set<string>;           // authorization codes the token endpoint accepts, once each
  accessTokens: Set<string>;    // bearer tokens the API accepts
  refreshTokens: Set<string>;   // refresh tokens the token endpoint accepts, once each (Intuit rotates them)
  failToken: string | null;     // answer token requests with this OAuth error
  failQueryFrom: number | null; // answer query number N and later with HTTP 500 (1 is the first query)
  tid: string | null;           // send this as the intuit_tid header on every answer, as Intuit does (null: send none)
  nullQueryBody: boolean;       // answer every query with the JSON body null
  failRevoke: boolean;          // answer revoke requests with HTTP 500 and revoke nothing
  /**
   * A customer update (POST .../customer with Id, SyncToken and sparse: true) is answered as QuickBooks is understood to
   * answer one; like the request itself, this has not been checked against a real company (CUSTOMER_UPDATE in
   * src/plugins/quickbooks/connection/client.ts lists what the owner's sandbox check must confirm, and the stub must follow it).
   * The SyncToken must be the stored customer's, or the answer is HTTP 400 with Fault code 5010 and nothing changes.
   * Each top-level field sent replaces the stored one; an empty string clears (a part of the address, or the phone); what
   * isn't sent stays, unless the request left out `sparse: true`, in which case it is gone, as in a full update. The
   * token goes up by one and the answer is `{ Customer }` as now stored. An Id the stub doesn't hold answers code 610.
   * The email update (EMAIL_UPDATE: `PrimaryEmailAddr: { Address }` alone, the whole field as it is to be) is the same
   * request to the same address and is answered the same way, with the same switches below; nor has it been checked.
   */
  /**
   * A customer create (POST .../customer with no Id, CUSTOMER_WRITES in src/plugins/quickbooks/connection/client.ts) is answered as
   * QuickBooks is understood to answer one, which has not been checked against a real company either: the next numeric
   * Id, SyncToken "0", Active, and the fields sent. A DisplayName that any customer has, ignoring case, or that is in
   * `otherNames` (a vendor's or an employee's), is refused with code 6240, on a create and on an update that sends one.
   * `updateFault`, `loseUpdateAnswer`, `updateServerFault` and `dropApi` apply to every write, a create too.
   */
  otherNames: string[];
  inactiveTakesChildren: boolean; // a customer made inactive takes the customers under it with it (not what the sandbox did: see quirks.inactiveWithActiveUnder)
  updateFault: string | null;   // answer every customer update with HTTP 400 and this Fault code ("6000": a validation failure; "5010": a stale object)
  beforeUpdate: ((customer: Record<string, unknown>) => void) | null; // run on the stored customer as an update for it arrives, before its SyncToken is checked: someone editing in QuickBooks at that moment
  loseUpdateAnswer: boolean;    // make a customer update, then close the connection without answering: the change is in QuickBooks and the portal never hears
  /**
   * Make a customer update, then answer it with this HTTP status (a 5xx) and a SystemFault that carries this code: a
   * server error after the change was made. QuickBooks sends its system errors as a 500 or 503 with a Fault in them.
   */
  updateServerFault: { status: number; code: string } | null;
  dropApi: boolean;             // close the connection on every API request without answering: QuickBooks can't be reached
  /**
   * The buy-out invoice writes (INVOICE_WRITES in src/plugins/quickbooks/connection/client.ts), answered as QuickBooks is understood to
   * answer them, which has not been checked against a real company. A create (POST .../invoice) adds an invoice to
   * `invoices`: the next Id from 5001, SyncToken "0", the customer, the lines and the private note sent, TotalAmt and
   * Balance the line's Amount, an InvoiceLink only as quirks.invoiceLinkHost and quirks.linkNeedsEmail say, and answers `{ Invoice }`. A void (POST .../invoice?operation=void with
   * Id and SyncToken) needs the stored SyncToken (else 5010), refuses an invoice with anything paid on it with
   * STUB_PAID_VOID_FAULT (the real code is unconfirmed: INVOICE_WRITES check 6), and sets TotalAmt and Balance to 0.
   * `failNext`, `rateLimitNext` and `dropApi` apply to them as to every request.
   */
  invoiceFault: string | null;    // answer every invoice write with HTTP 400 and this Fault code, making nothing
  loseInvoiceAnswer: boolean;     // make or void the invoice, then close the connection without answering
  /**
   * QuickBooks' automated sales tax, as Intuit's guide describes it: each invoice made is taxed by the state of its
   * ship-to, or with none by the company's own (`company`), at that state's rate (`rates`, none for one not named), on
   * every line whose product isn't tax exempt in `items`. Null (as a reset leaves it): no tax, and no tax detail.
   */
  salesTax: { company: string; rates: Record<string, number> } | null;
  /** Run on an invoice just made, before it is answered: QuickBooks making something other than what was asked. */
  afterInvoiceMade: ((invoice: Record<string, unknown>) => void) | null;
  beforeVoid: ((invoice: Record<string, unknown>) => void) | null; // run on the stored invoice as a void arrives: a payment made in QuickBooks at that moment
  /**
   * How the stub answers what the check of the portal's requests tries (src/plugins/quickbooks/sandbox-check/), each switch
   * one way QuickBooks might answer. reset() puts back the defaults, which answer as the stub always has;
   * intuitLike() in tests/helpers/sandbox-check.ts sets every one the way the portal expects of a real company.
   */
  quirks: StubQuirks;
  dropToken: boolean;           // close the connection on every token request without answering: Intuit can't be reached
  onApiRequest: ((call: StubCall) => void | Promise<unknown>) | null; // run, and waited for, as each API request arrives, before anything about it is checked: a token revoked at that moment, say
  revokeDelayMs: number;
  tokenDelayMs: number; queryDelayMs: number; companyInfoDelayMs: number; refreshExpiresIn: number;
  tokenCalls(): StubCall[]; apiCalls(): StubCall[]; reset(): void; close(): Promise<void>;
  /**
   * Resolves once every request the stub has received has been answered, or dropped, and its delay is over: for a test
   * that left a slow request running (the portal gave up on it) and waits for it to reach this test's switches. A request
   * still waiting when reset() runs is dropped after its wait, unanswered, and never reaches the next test's.
   */
  idle(): Promise<void>;
};

export type StubQuirks = {
  emptyKeeps: boolean;                // an empty string sent in an update leaves the field as it was, instead of clearing it
  limits: Record<string, number>;     // the longest value a field takes ("PrimaryPhone.FreeFormNumber": 30); a longer one is refused with `limitCode`
  limitCode: string;
  checkEmail: boolean;                // an email field that isn't addresses is refused with `limitCode`
  staleCode: string;                  // the code for an update or void with an old SyncToken
  duplicateCode: string;              // the code for a name already in use
  fullNames: boolean;                 // a customer read by id carries FullyQualifiedName, built from its ParentRef chain
  balances: boolean;                  // a customer read by id carries Balance and BalanceWithJobs worked out from `invoices`
  inactiveWithBalance: string | null; // refuse making a customer that owes something inactive, with this code ("6220", as the sandbox did on 2026-11-17)
  parentVersionFollows: boolean;      // an update of a customer under a family, or a create under it, raises the family's own SyncToken too (not known of QuickBooks: the check's "familyVersionRose" says)
  inactiveWithActiveUnder: string | null; // refuse making a customer inactive while an active customer is under it, with this code ("800", as the sandbox did on 2026-11-17)
  copyFamilyContact: boolean;         // a sub-customer made under a family is given the family's phone and address
  invoiceLinkHost: string | null;     // the host of a made invoice's InvoiceLink; null for no link
  /**
   * A made invoice gets its InvoiceLink only when it was sent a bill-to email address (BillEmail.Address) and online
   * payment (AllowOnlineACHPayment or AllowOnlineCreditCardPayment). Said of QuickBooks outside Intuit's reference, which
   * could not be read, and matching the sandbox on 2026-11-17: the invoice made as a buy-out is made, with no
   * BillEmail, came back with no link. False makes a link for every made invoice, as the stub once did.
   */
  linkNeedsEmail: boolean;
  keepPrivateNote: boolean;           // a made invoice keeps the PrivateNote sent
  termDays: number;                   // the days an invoice made with no DueDate is due after its TxnDate (its terms)
  keepDueDate: boolean;               // a made invoice keeps the DueDate sent; false gives it its terms' day whatever was sent
  invoiceEmailStatus: string | null;  // a made invoice's EmailStatus, whatever was sent ("EmailSent"); null keeps what was sent
  createDrops: string[];              // fields a customer create leaves out of what it makes ("CustomerTypeRef", "BillWithParent")
  emailFirstOnly: boolean;            // an email field of several addresses is stored as its first address alone
  namesUnderParent: boolean;          // a create's or a rename's name is refused only when another customer under the same parent has it (not known of QuickBooks: the check's duplicate_name_other_parent says)
  /**
   * A write (a POST to the API) that carries no `requestid` is refused with 400 and code "no_request_id", which no
   * QuickBooks code is: every write the portal sends carries one (docs/agents/quickbooks-writes.md), so any test that
   * makes a write proves it. Not what QuickBooks does: it takes a write with none.
   */
  requireRequestId: boolean;
  /**
   * A write whose `requestid` the stub answered before is answered again with that earlier answer, its status and
   * body, and changes nothing. One way QuickBooks might treat a repeated ID, not known of it: the check's
   * `repeat_request_id` says what it does.
   */
  replayRequestIds: boolean;
  /**
   * The sales tax a made invoice carries, in cents: on top of its lines less any discount, in `TotalAmt` and in
   * `TxnTaxDetail.TotalTax`, as Intuit's invoice reference has them (read 2026-12-24). Null leaves the tax detail out.
   */
  invoiceTaxCents: number | null;
  /**
   * What a made invoice does with a discount line. `takes`: its amount comes off, as documented. The others are guesses,
   * which no page of Intuit's says: `drops` makes the invoice without the line (a forum report has QuickBooks ignore
   * it), and a code ("6000") refuses the invoice.
   */
  discountLine: "takes" | "drops" | (string & {});
  /** A made invoice's TotalAmt, in cents, whatever its lines come to: a guess at QuickBooks working it out another way. */
  invoiceTotalCents: number | null;
  /** What a made invoice's TxnTaxDetail is, whatever its tax: for an answer the portal can't read. */
  invoiceTaxDetail: unknown;
};
export const defaultQuirks = (): StubQuirks => ({ emptyKeeps: false, limits: {}, limitCode: "6000", checkEmail: false, staleCode: "5010", duplicateCode: "6240", fullNames: false,
  balances: false, inactiveWithBalance: "6220", inactiveWithActiveUnder: "800", parentVersionFollows: false, copyFamilyContact: false, invoiceLinkHost: "connect.intuit.com", linkNeedsEmail: true, keepPrivateNote: true,
  invoiceEmailStatus: null, createDrops: [], emailFirstOnly: false, namesUnderParent: false, requireRequestId: true, replayRequestIds: false,
  termDays: 30, keepDueDate: true, invoiceTaxCents: null, discountLine: "takes", invoiceTotalCents: null, invoiceTaxDetail: undefined });

/** A calendar date some days after another (YYYY-MM-DD). */
const daysAfter = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The first field of a write's body longer than its limit, as "Object.Field" or "Field". */
function overLimit(sent: Record<string, unknown>, limits: Record<string, number>): boolean {
  return Object.entries(limits).some(([path, max]) => {
    const [top, inner] = path.split(".");
    const v = inner ? (sent[top!] as Record<string, unknown> | undefined)?.[inner] : sent[top!];
    return typeof v === "string" && v.length > max;
  });
}
const ADDRESSES = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+(\s*[,; ]\s*[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+)*$/;

/** The code the stub refuses the void of a paid or part-paid invoice with. QuickBooks' own is not known yet (INVOICE_WRITES check 6). */
export const STUB_PAID_VOID_FAULT = "6140";

/** A value as a customer update stores it: an empty string clears, in an object too, and an object left with nothing is gone. */
function withoutEmpty(value: unknown): unknown {
  if (value === "") return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const kept = Object.entries(value).filter(([, v]) => v !== "");
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** Intuit's token and revoke endpoints and the QuickBooks query API, enough for the portal's real client to talk to. */
export async function startQboStub(): Promise<QboStub> {
  let issued = 0, queries = 0, answering = 0, open = 0;
  /** The answer the stub gave each write's `requestid` first (quirks.replayRequestIds): a 401, 429 or 5xx is not kept. */
  const answered = new Map<string, { status: number; value: unknown }>();
  // reset() starts a new generation. A request remembers the one it arrived in and, after every wait in its handler, is
  // dropped (its socket destroyed) if a reset came in between: a slow request a test gave up on never reaches the next
  // test's switches, records, calls or counts. Within one generation nothing changes.
  let generation = 0;
  const waitingForIdle: (() => void)[] = [];
  const settle = (answer: () => Promise<unknown>) => {
    open++;
    void answer().finally(() => { if (--open === 0) for (const wake of waitingForIdle.splice(0)) wake(); });
  };
  const stub = { calls: [], customers: [], types: [], companyName: "Stub Boosters", codes: new Set(), accessTokens: new Set(), refreshTokens: new Set(),
    invoices: [], items: [], accounts: [], preferences: null, itemFault: null, loseItemAnswer: false, beforeItemUpdate: null, itemUpdateKeeps: null, failItems: false, failAccounts: false, beforeItemsAnswer: null, oddItemAnswer: null, refuseInQuery: false, oddInvoiceAnswer: null, oddRosterAnswer: null, rateLimitNext: 0, failNext: 0, apiDelayMs: 0, peakApi: 0,
    otherNames: [], inactiveTakesChildren: false, updateFault: null, beforeUpdate: null, loseUpdateAnswer: false, updateServerFault: null, dropApi: false, dropToken: false, onApiRequest: null,
    invoiceFault: null, loseInvoiceAnswer: false, salesTax: null, afterInvoiceMade: null, beforeVoid: null, quirks: defaultQuirks(),
    failToken: null, failQueryFrom: null, tid: null, nullQueryBody: false, failRevoke: false, revokeDelayMs: 0, tokenDelayMs: 0, queryDelayMs: 0, companyInfoDelayMs: 0, refreshExpiresIn: 8_640_000 } as unknown as QboStub;
  const server: Server = createServer((req, res) => {
    const born = generation;
    // True, with the connection closed unanswered, when the stub was reset since this request arrived.
    const stale = () => { if (born === generation) return false; req.socket.destroy(); return true; };
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => settle(async () => {
      if (stale()) return;
      const url = new URL(req.url!, "http://stub");
      const call: StubCall = { method: req.method!, path: url.pathname, query: url.searchParams, auth: req.headers.authorization ?? "", body };
      stub.calls.push(call);
      const requestId = call.method === "POST" && url.pathname.startsWith("/v3/company/") ? url.searchParams.get("requestid") : null;
      const json = (status: number, value: unknown) => {
        if (requestId !== null && status !== 401 && status !== 429 && status < 500 && !answered.has(requestId)) answered.set(requestId, { status, value });
        res.writeHead(status, { "content-type": "application/json", ...(stub.tid ? { intuit_tid: stub.tid } : {}) }); res.end(JSON.stringify(value));
      };
      // A refused write, as QuickBooks sends one: always HTTP 400, told apart by the code. The words are never the portal's to keep.
      const fault = (code: string) => ({ Fault: { Error: [{ Message: "a message the portal must never store", Detail: "a detail the portal must never store", code, element: "" }], type: "ValidationFault" }, time: new Date().toISOString() });
      // Intuit's token and revoke endpoints take the app's keys as HTTP Basic: a Client ID and a secret, both present.
      const keys = /^Basic (.+)$/.exec(call.auth)?.[1];
      const hasAppKeys = keys !== undefined && /^[^:]+:.+$/.test(Buffer.from(keys, "base64").toString("utf8"));
      if (url.pathname === "/token") {
        if (stub.dropToken) { req.socket.destroy(); return; }
        if (stub.tokenDelayMs) await new Promise((r) => setTimeout(r, stub.tokenDelayMs));
        if (stale()) return;
        const form = new URLSearchParams(body);
        if (!hasAppKeys) return json(401, { error: "invalid_client" });
        if (stub.failToken) return json(400, { error: stub.failToken, error_description: "a description the portal must never store" });
        const grant = form.get("grant_type");
        // A code is exchanged with the address Intuit sent the Admin back to; Intuit refuses one that doesn't match.
        const redirectOk = /\/api\/quickbooks\/callback$/.test(form.get("redirect_uri") ?? "");
        const ok = grant === "authorization_code" ? redirectOk && stub.codes.delete(form.get("code") ?? "") : grant === "refresh_token" ? stub.refreshTokens.delete(form.get("refresh_token") ?? "") : false;
        if (!ok) return json(400, { error: "invalid_grant" });
        issued++;
        stub.accessTokens.add(`at-${issued}`); stub.refreshTokens.add(`rt-${issued}`);
        return json(200, { access_token: `at-${issued}`, refresh_token: `rt-${issued}`, expires_in: 3600, x_refresh_token_expires_in: stub.refreshExpiresIn, token_type: "bearer" });
      }
      if (url.pathname === "/revoke") {
        if (!hasAppKeys) return json(401, { error: "invalid_client" });
        if (stub.revokeDelayMs) await new Promise((r) => setTimeout(r, stub.revokeDelayMs));
        if (stale()) return;
        if (stub.failRevoke) return json(500, { error: "a revoke answer the portal must never store" });
        let token: unknown;
        try { token = (JSON.parse(body) as { token?: unknown }).token; } catch { return json(400, {}); }
        if (typeof token === "string") stub.refreshTokens.delete(token);
        return json(200, {});
      }
      if (!url.pathname.startsWith("/v3/company/")) return json(404, {});
      await stub.onApiRequest?.(call);
      if (stale()) return;
      if (stub.dropApi) { req.socket.destroy(); return; }
      if (!stub.accessTokens.has(call.auth.replace(/^Bearer /, ""))) return json(401, { fault: { error: [{ code: "3200" }] } });
      if (call.method === "POST" && requestId === null && stub.quirks.requireRequestId) return json(400, fault("no_request_id"));
      const earlier = requestId !== null && stub.quirks.replayRequestIds ? answered.get(requestId) : undefined;
      if (earlier) { res.writeHead(earlier.status, { "content-type": "application/json" }); res.end(JSON.stringify(earlier.value)); return; }
      answering++; stub.peakApi = Math.max(stub.peakApi, answering);
      // reset() sets the count back to 0, so a request of an earlier generation no longer counts down.
      res.once("close", () => { if (born === generation) answering--; });
      if (stub.apiDelayMs) await new Promise((r) => setTimeout(r, stub.apiDelayMs));
      if (stale()) return;
      if (stub.rateLimitNext > 0) { stub.rateLimitNext--; return json(429, { Fault: { Error: [{ Message: "a throttling message the portal must never store", code: "3001" }] } }); }
      if (stub.failNext > 0) { stub.failNext--; return json(500, { Fault: { Error: [{ Message: "a message the portal must never store" }] } }); }
      if (call.method === "POST" && /\/item$/.test(url.pathname)) {
        if (stub.itemFault) return json(400, fault(stub.itemFault));
        let sent: Record<string, unknown>;
        try { sent = JSON.parse(body) as Record<string, unknown>; } catch { return json(400, fault("2020")); }
        if (sent.Id !== undefined) {
          // A sparse update (ITEM_WRITES.update), from Intuit's documentation, not checked against a real company: the
          // fields sent and no other, from the version it holds (else 5010), a name no other item has (else 6240).
          const held = stub.items.find((i) => i.Id === sent.Id);
          if (!held || sent.sparse !== true) return json(400, fault("610"));
          if (stub.beforeItemUpdate) { const act = stub.beforeItemUpdate; stub.beforeItemUpdate = null; act(held); }
          if (sent.SyncToken !== held.SyncToken) return json(400, fault("5010"));
          if (typeof sent.Name === "string" && stub.items.some((i) => i !== held && String(i.Name).toLowerCase() === String(sent.Name).toLowerCase())) return json(400, fault("6240"));
          const fields = Object.fromEntries(Object.entries(sent).filter(([k]) => !["Id", "SyncToken", "sparse"].includes(k)));
          // As a customer's name was seen to in the sandbox; an item's hasn't been tried (ITEM_WRITES, note 9).
          if (typeof sent.Active === "boolean") held.Name = sent.Active ? String(held.Name).replace(/ \(deleted\)$/, "") : `${String(held.Name).replace(/ \(deleted\)$/, "")} (deleted)`;
          Object.assign(held, fields, { SyncToken: String(Number(held.SyncToken) + 1) }, stub.itemUpdateKeeps ?? {});
          if (stub.loseItemAnswer) { stub.loseItemAnswer = false; return json(503, {}); }
          return json(200, { Item: held });
        }
        const name = typeof sent.Name === "string" ? sent.Name : "";
        if (!name || !(sent.IncomeAccountRef as { value?: unknown } | undefined)?.value) return json(400, fault("2020"));
        if (stub.items.some((i) => String(i.Name).toLowerCase() === name.toLowerCase())) return json(400, fault("6240"));
        const id = String(9000 + stub.items.length + 1);
        const made = { Id: id, SyncToken: "0", Name: name, FullyQualifiedName: name, Type: sent.Type, UnitPrice: sent.UnitPrice, Taxable: sent.Taxable, Active: true, IncomeAccountRef: sent.IncomeAccountRef,
          ...(sent.Description !== undefined ? { Description: sent.Description } : {}),
          ...(sent.TrackQtyOnHand ? { TrackQtyOnHand: true, QtyOnHand: sent.QtyOnHand, AssetAccountRef: sent.AssetAccountRef, ExpenseAccountRef: sent.ExpenseAccountRef } : {}) };
        stub.items.push(made);
        if (stub.loseItemAnswer) { stub.loseItemAnswer = false; return json(503, {}); }
        return json(200, { Item: made });
      }
      if (url.pathname.endsWith("/preferences")) {
        return stub.preferences === null ? json(404, {}) : json(200, { Preferences: stub.preferences });
      }
      if (call.method === "POST" && /\/invoice$/.test(url.pathname)) {
        // The buy-out invoice writes (INVOICE_WRITES): a create, or a void with operation=void.
        if (stub.invoiceFault) return json(400, fault(stub.invoiceFault));
        let sent: Record<string, unknown>;
        try { sent = JSON.parse(body) as Record<string, unknown>; } catch { return json(400, fault("2010")); }
        if (url.searchParams.get("operation") === "void") {
          const stored = stub.invoices.find((i) => i.Id === sent.Id);
          if (!stored) return json(400, fault("610"));
          stub.beforeVoid?.(stored);
          if (sent.SyncToken !== String(stored.SyncToken ?? "0")) return json(400, fault(stub.quirks.staleCode));
          if (Number(stored.Balance) < Number(stored.TotalAmt)) return json(400, fault(STUB_PAID_VOID_FAULT));
          Object.assign(stored, { TotalAmt: 0, Balance: 0, TxnTaxDetail: { TotalTax: 0 }, SyncToken: String(Number(stored.SyncToken ?? 0) + 1), MetaData: { LastUpdatedTime: new Date().toISOString() } });
          if (stub.loseInvoiceAnswer) { req.socket.destroy(); return; }
          return json(200, { Invoice: stored, time: new Date().toISOString() });
        }
        if (url.searchParams.has("operation") || sent.Id !== undefined) return json(400, fault("2010"));
        // A buy-out's invoice has one line; a store order's one per order line (INVOICE_WRITES.storeCreate), and one more
        // for its discount. The total is the sales lines less the discount's, whose amount is positive, and any tax, which
        // is on the full price: `salesTax` works it out by line and address, and the quirk `invoiceTaxCents` sets it outright.
        const asked = (Array.isArray(sent.Line) ? sent.Line : []) as { Amount?: unknown; DetailType?: unknown; SalesItemLineDetail?: { ItemRef?: { value?: unknown } } }[];
        const isDiscount = (l: { DetailType?: unknown }) => l?.DetailType === "DiscountLineDetail";
        const { discountLine, invoiceTaxCents, invoiceTotalCents, invoiceTaxDetail } = stub.quirks;
        if (asked.some(isDiscount) && discountLine !== "takes" && discountLine !== "drops") return json(400, fault(discountLine));
        const lines = discountLine === "drops" ? asked.filter((l) => !isDiscount(l)) : asked, sales = lines.filter((l) => !isDiscount(l));
        if (typeof (sent.CustomerRef as { value?: unknown } | undefined)?.value !== "string" || sales.length === 0 || lines.some((l) => typeof l?.Amount !== "number")) return json(400, fault("2020"));
        const productOf = (l: (typeof lines)[number]) => stub.items.find((i) => i.Id === l.SalesItemLineDetail?.ItemRef?.value);
        // A product that isn't there, or is inactive, is refused, once a test has said what the company sells.
        if (stub.items.length > 0 && sales.some((l) => productOf(l)?.Active !== true)) return json(400, fault("2500"));
        const cents = (of: typeof lines) => Math.round(of.reduce((n, l) => n + (isDiscount(l) ? -1 : 1) * (l.Amount as number) * 100, 0));
        const state = (sent.ShipAddr as { CountrySubDivisionCode?: string } | undefined)?.CountrySubDivisionCode ?? stub.salesTax?.company ?? "";
        const taxCents = invoiceTaxCents ?? (stub.salesTax === null ? null : Math.round(cents(sales.filter((l) => productOf(l)?.Taxable !== false)) * (stub.salesTax.rates[state] ?? 0)));
        const line = { Amount: (invoiceTotalCents ?? cents(lines) + (taxCents ?? 0)) / 100 };
        const next = String(Math.max(5000, ...stub.invoices.map((i) => Number(i.Id)).filter((n) => !Number.isNaN(n))) + 1);
        const today = new Date().toISOString().slice(0, 10);
        // As Intuit's Invoice reference says (read 2026-12-24): today when no TxnDate is sent, and with no DueDate the
        // terms' days after it. One sent is kept, which the page doesn't say in words: the sandbox check's step finds out.
        const txnDate = typeof sent.TxnDate === "string" ? sent.TxnDate : today;
        const billed = typeof (sent.BillEmail as { Address?: unknown } | undefined)?.Address === "string" && (sent.BillEmail as { Address: string }).Address !== "";
        const payable = sent.AllowOnlineACHPayment === true || sent.AllowOnlineCreditCardPayment === true;
        const linked = stub.quirks.invoiceLinkHost !== null && (!stub.quirks.linkNeedsEmail || (billed && payable));
        const made: Record<string, unknown> = { ...sent, Line: lines, ...(taxCents === null ? {} : { TxnTaxDetail: { TotalTax: taxCents / 100 } }),
          ...(invoiceTaxDetail === undefined ? {} : { TxnTaxDetail: invoiceTaxDetail }), Id: next, SyncToken: "0", DocNumber: next, TxnDate: txnDate, DueDate: (stub.quirks.keepDueDate ? sent.DueDate : undefined) ?? daysAfter(txnDate, stub.quirks.termDays),
           TotalAmt: line.Amount, Balance: line.Amount,
          ...(linked ? { InvoiceLink: `https://${stub.quirks.invoiceLinkHost}/t/scs-v1-stub-${next}` } : {}), MetaData: { CreateTime: new Date().toISOString() } };
        if (!stub.quirks.keepPrivateNote) delete made.PrivateNote;
        if (stub.quirks.invoiceEmailStatus !== null) made.EmailStatus = stub.quirks.invoiceEmailStatus;
        stub.afterInvoiceMade?.(made);
        stub.invoices.push(made);
        if (stub.loseInvoiceAnswer) { req.socket.destroy(); return; }
        return json(200, { Invoice: made, time: new Date().toISOString() });
      }
      if (call.method === "POST") {
        // The customer writes the portal sends. Anything else posted to the API is refused.
        if (!/\/customer$/.test(url.pathname)) return json(400, fault("2010"));
        if (stub.updateFault) return json(400, fault(stub.updateFault));
        let sent: Record<string, unknown>;
        try { sent = JSON.parse(body) as Record<string, unknown>; } catch { return json(400, fault("2010")); }
        if (overLimit(sent, stub.quirks.limits)) return json(400, fault(stub.quirks.limitCode));
        const address = (sent.PrimaryEmailAddr as { Address?: unknown } | undefined)?.Address;
        if (stub.quirks.checkEmail && typeof address === "string" && address !== "" && !ADDRESSES.test(address.trim())) return json(400, fault(stub.quirks.limitCode));
        // A name taken by any customer (other than the one updated), vendor or employee is refused (CUSTOMER_WRITES).
        const nameTaken = (name: unknown, except: unknown) => typeof name === "string" && [...stub.customers.filter((c) => c.Id !== except).map((c) => c.DisplayName), ...stub.otherNames]
          .some((n) => typeof n === "string" && n.trim().toLowerCase() === name.trim().toLowerCase());
        if (sent.Id === undefined) {
          // A create (CUSTOMER_WRITES.create): the next Id, version 0, active, with the fields sent.
          if (typeof sent.DisplayName !== "string" || !sent.DisplayName.trim()) return json(400, fault("2020"));
          const parentId = (sent.ParentRef as { value?: unknown } | undefined)?.value;
          // With `namesUnderParent`, a create's name is met only against the customers under the same parent (and the
          // vendors' and employees'): QuickBooks taking a second name under another family (stage 3's slice 9h asks).
          const sameParent = (c: Record<string, unknown>) => ((c.ParentRef as { value?: unknown } | undefined)?.value ?? null) === (parentId ?? null);
          const takenHere = typeof sent.DisplayName === "string" && [...stub.customers.filter(sameParent).map((c) => c.DisplayName), ...stub.otherNames]
            .some((n) => typeof n === "string" && n.trim().toLowerCase() === String(sent.DisplayName).trim().toLowerCase());
          if (stub.quirks.namesUnderParent ? takenHere : nameTaken(sent.DisplayName, null)) return json(400, fault(stub.quirks.duplicateCode));
          if (parentId !== undefined && !stub.customers.some((c) => c.Id === parentId)) return json(400, fault("2500"));
          const next = String(Math.max(0, ...stub.customers.map((c) => Number(c.Id)).filter((n) => !Number.isNaN(n))) + 1);
          const family = parentId !== undefined && stub.quirks.copyFamilyContact ? stub.customers.find((c) => c.Id === parentId) : undefined;
          const copied = family ? Object.fromEntries((["PrimaryPhone", "BillAddr"] as const).filter((f) => family[f] !== undefined && sent[f] === undefined).map((f) => [f, family[f]])) : {};
          const made: Record<string, unknown> = { ...copied, ...sent, Id: next, SyncToken: "0", Active: true, MetaData: { CreateTime: new Date().toISOString(), LastUpdatedTime: new Date().toISOString() } };
          for (const f of stub.quirks.createDrops) delete made[f];
          stub.customers.push(made);
          // A customer made under a family raises the family's version too, as an update under it does (parentVersionFollows).
          if (stub.quirks.parentVersionFollows && parentId !== undefined) {
            const parent = stub.customers.find((c) => c.Id === parentId);
            if (parent) parent.SyncToken = String(Number(parent.SyncToken ?? 0) + 1);
          }
          if (stub.loseUpdateAnswer) { req.socket.destroy(); return; }
          if (stub.updateServerFault) return json(stub.updateServerFault.status, { ...fault(stub.updateServerFault.code), Fault: { ...fault(stub.updateServerFault.code).Fault, type: "SystemFault" } });
          return json(200, { Customer: made, time: new Date().toISOString() });
        }
        const at = stub.customers.findIndex((c) => c.Id === sent.Id);
        if (at < 0) return json(400, fault("610"));
        stub.beforeUpdate?.(stub.customers[at]!);
        const stored = stub.customers[at]!;
        if (sent.SyncToken !== String(stored.SyncToken ?? "0")) return json(400, fault(stub.quirks.staleCode));
        // With `namesUnderParent`, a rename is met only against the other customers under the same parent, as a create is.
        const underSame = (c: Record<string, unknown>) => c.Id !== stored.Id && ((c.ParentRef as { value?: unknown } | undefined)?.value ?? null) === ((stored.ParentRef as { value?: unknown } | undefined)?.value ?? null);
        const renamedOver = stub.quirks.namesUnderParent ? typeof sent.DisplayName === "string" && [...stub.customers.filter(underSame).map((c) => c.DisplayName), ...stub.otherNames]
          .some((n) => typeof n === "string" && n.trim().toLowerCase() === String(sent.DisplayName).trim().toLowerCase()) : nameTaken(sent.DisplayName, stored.Id);
        if ("DisplayName" in sent && renamedOver) return json(400, fault(stub.quirks.duplicateCode));
        if (sent.Active === false && stub.quirks.inactiveWithBalance && stub.invoices.some((i) => (i.CustomerRef as { value?: unknown } | undefined)?.value === stored.Id && Number(i.Balance) > 0)) return json(400, fault(stub.quirks.inactiveWithBalance));
        // As the sandbox answered a family on 2026-11-17: refused while a customer directly under it is active, taken once none is.
        if (sent.Active === false && stub.quirks.inactiveWithActiveUnder && !stub.inactiveTakesChildren
          && stub.customers.some((c) => (c.ParentRef as { value?: unknown } | undefined)?.value === stored.Id && c.Active !== false)) return json(400, fault(stub.quirks.inactiveWithActiveUnder));
        // Making a family inactive makes the customers under it inactive too, when the test says QuickBooks does so.
        if (sent.Active === false && stub.inactiveTakesChildren) for (const c of stub.customers) if ((c.ParentRef as { value?: unknown } | undefined)?.value === stored.Id) c.Active = false;
        const updated: Record<string, unknown> = sent.sparse === true ? { ...stored } : { Id: stored.Id };
        for (const [field, value] of Object.entries(sent)) {
          if (field === "Id" || field === "SyncToken" || field === "sparse") continue;
          // An empty string clears, unless the test says QuickBooks keeps what was there (quirks.emptyKeeps).
          const merged = stub.quirks.emptyKeeps && typeof value === "object" && value !== null && !Array.isArray(value) && typeof stored[field] === "object"
            ? { ...(stored[field] as object), ...Object.fromEntries(Object.entries(value).filter(([, v]) => v !== "")) } : value;
          if (stub.quirks.emptyKeeps && merged === "") continue;
          const first = stub.quirks.emailFirstOnly && field === "PrimaryEmailAddr" && typeof (merged as { Address?: unknown })?.Address === "string"
            ? { Address: ((merged as { Address: string }).Address.split(/[,; ]+/)[0] ?? "") } : merged;
          const kept = withoutEmpty(first);
          if (kept === undefined) delete updated[field]; else updated[field] = kept;
        }
        updated.SyncToken = String(Number(stored.SyncToken ?? 0) + 1);
        updated.MetaData = { ...(stored.MetaData as object | undefined), LastUpdatedTime: new Date().toISOString() };
        stub.customers[at] = updated;
        if (stub.quirks.parentVersionFollows) {
          const parent = stub.customers.find((c) => c.Id === (stored.ParentRef as { value?: unknown } | undefined)?.value);
          if (parent) parent.SyncToken = String(Number(parent.SyncToken ?? 0) + 1);
        }
        if (stub.loseUpdateAnswer) { req.socket.destroy(); return; }
        if (stub.updateServerFault) return json(stub.updateServerFault.status, { ...fault(stub.updateServerFault.code), Fault: { ...fault(stub.updateServerFault.code).Fault, type: "SystemFault" } });
        return json(200, { Customer: updated, time: new Date().toISOString() });
      }
      const byId = /\/customer\/([^/]+)$/.exec(url.pathname)?.[1];
      if (byId !== undefined) {
        const customer = stub.customers.find((c) => c.Id === decodeURIComponent(byId));
        // QuickBooks answers a record it doesn't have with a 400 and a fault, not a 404.
        if (!customer) return json(400, { Fault: { Error: [{ Message: "Object Not Found" }] } });
        const parentOf = (c: Record<string, unknown>) => (c.ParentRef as { value?: unknown } | undefined)?.value;
        const owed = (id: unknown) => stub.invoices.filter((i) => (i.CustomerRef as { value?: unknown } | undefined)?.value === id).reduce((n, i) => n + Number(i.Balance ?? 0), 0);
        const under = (id: unknown): Record<string, unknown>[] => stub.customers.filter((c) => parentOf(c) === id).flatMap((c) => [c, ...under(c.Id)]);
        const fullName = (c: Record<string, unknown>): string => { const up = stub.customers.find((x) => x.Id === parentOf(c)); return up ? `${fullName(up)}:${String(c.DisplayName)}` : String(c.DisplayName); };
        return json(200, { Customer: { ...customer,
          ...(stub.quirks.balances ? { Balance: owed(customer.Id), BalanceWithJobs: [customer, ...under(customer.Id)].reduce((n, c) => n + owed(c.Id), 0) } : {}),
          ...(stub.quirks.fullNames ? { FullyQualifiedName: fullName(customer) } : {}) } });
      }
      if (url.pathname.includes("/companyinfo/")) {
        if (stub.companyInfoDelayMs) await new Promise((r) => setTimeout(r, stub.companyInfoDelayMs));
        if (stale()) return;
        return json(200, { CompanyInfo: { CompanyName: stub.companyName } });
      }
      if (url.pathname.endsWith("/query")) {
        queries++;
        if (stub.queryDelayMs) await new Promise((r) => setTimeout(r, stub.queryDelayMs));
        if (stale()) return;
        if (stub.failQueryFrom !== null && queries >= stub.failQueryFrom) return json(500, { Fault: { Error: [{ Message: "a message the portal must never store" }] } });
        if (stub.nullQueryBody) return json(200, null);
        const q = url.searchParams.get("query") ?? "";
        const entity = /from (\w+)/i.exec(q)?.[1] ?? "";
        const start = Number(/startposition (\d+)/i.exec(q)?.[1] ?? 1), max = Number(/maxresults (\d+)/i.exec(q)?.[1] ?? 100);
        // An entity the stub doesn't hold is refused, as QuickBooks refuses a query it can't parse: never the customer list.
        if (!["Customer", "CustomerType", "Invoice", "Item", "Account"].includes(entity)) return json(400, { Fault: { Error: [{ Message: "QueryParserError" }] } });
        let matched: Record<string, unknown>[];
        // `where Id in ('1', '2')` (BY_ID_QUERY): those alone, and only the active ones, as any query with no Active asked for.
        const inIds = /where Id in \(([^)]*)\)/i.exec(q)?.[1];
        // `where Name = '...'` (ITEM_NAMED_QUERY): that exact name, active or not, its escapes taken out.
        const named = /from Item where Name = '((?:[^'\\]|\\.)*)' and Active in \(true, false\)/i.exec(q)?.[1]?.replace(/\\(.)/g, "$1");
        // `where Id = '1' and Active in (true, false)` (ITEM_ANY_QUERY): that one, active or not.
        const anyId = /from Item where Id = '(\d+)' and Active in \(true, false\)/i.exec(q)?.[1];
        const byIds = (rows: Record<string, unknown>[]) => (anyId !== undefined ? rows.filter((r) => r.Id === anyId) : named !== undefined ? rows.filter((r) => r.Name === named) : inIds === undefined ? rows
          : rows.filter((r) => [...inIds.matchAll(/'([^']*)'/g)].some((m) => m[1] === String(r.Id)) && r.Active !== false));
        if (entity === "Invoice") {
          // The two filters the portal sends: CustomerRef in ('1','2') and CustomerRef = '1'. Any other invoice query is refused.
          const list = /where CustomerRef in \(([^)]*)\)/i.exec(q)?.[1], one = /where CustomerRef = '([^']*)'/i.exec(q)?.[1];
          if (list === undefined && one === undefined) return json(400, { Fault: { Error: [{ Message: "QueryParserError" }] } });
          if (list !== undefined && stub.refuseInQuery) return json(400, { Fault: { Error: [{ Message: "QueryValidationError: a message the portal must never store" }] } });
          if (stub.oddInvoiceAnswer && (list !== undefined || !stub.oddInvoiceAnswer.inFormOnly)) return json(200, stub.oddInvoiceAnswer.body);
          const ids = new Set(list !== undefined ? [...list.matchAll(/'([^']*)'/g)].map((m) => m[1]!) : [one!]);
          const withLink = (url.searchParams.get("include") ?? "").toLowerCase() === "invoicelink";
          matched = stub.invoices.filter((i) => ids.has(String((i.CustomerRef as { value?: unknown } | undefined)?.value)))
            .map((i) => (withLink ? i : Object.fromEntries(Object.entries(i).filter(([field]) => field !== "InvoiceLink"))));
        } else if (entity === "Account") {
          if (stub.failAccounts) return json(500, {});
          matched = byIds(stub.accounts);
        } else if (entity === "Item") {
          if (stub.oddItemAnswer) return json(200, stub.oddItemAnswer.body);
          if (stub.failItems) return json(500, {});
          matched = inIds === undefined && named === undefined && anyId === undefined && stub.beforeItemsAnswer ? await stub.beforeItemsAnswer() : byIds(stub.items);
        } else {
          const odd = stub.oddRosterAnswer ?? {};
          if (entity === "Customer" && "customers" in odd) return json(200, odd.customers);
          if (entity === "CustomerType" && "types" in odd) return json(200, odd.types);
          matched = entity === "CustomerType" ? stub.types
            : /active in \(true, ?false\)/i.test(q) ? stub.customers : stub.customers.filter((c) => c.Active !== false);
        }
        // `orderby Id` sorts as QuickBooks was seen to in the sandbox (Ids compared as numbers); without it the rows
        // come back in whatever order the test stored them. A row with no numeric Id (some tests store junk) goes last.
        const idOf = (c: unknown) => { const n = Number((c as { Id?: unknown } | null)?.Id ?? NaN); return Number.isNaN(n) ? Infinity : n; };
        const all = /\borderby Id\b/i.test(q) ? [...matched].sort((a, b) => (idOf(a) === idOf(b) ? 0 : idOf(a) - idOf(b))) : matched;
        // The portal sends the type query with no paging clause, as it was tried against the sandbox: answer with every type.
        const unpagedTypes = entity === "CustomerType" && !/startposition|maxresults/i.test(q);
        const page = unpagedTypes ? all : all.slice(start - 1, start - 1 + max);
        return json(200, { QueryResponse: page.length ? { [entity]: page, startPosition: start, maxResults: page.length } : {} });
      }
      return json(404, {});
    }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stub.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.tokenCalls = () => stub.calls.filter((c) => c.path === "/token");
  stub.apiCalls = () => stub.calls.filter((c) => c.path.startsWith("/v3/"));
  stub.idle = () => (open === 0 ? Promise.resolve() : new Promise<void>((r) => waitingForIdle.push(r)));
  stub.reset = () => {
    generation++; answering = 0;
    stub.otherNames = []; stub.inactiveTakesChildren = false; stub.updateFault = null; stub.beforeUpdate = null; stub.loseUpdateAnswer = false; stub.updateServerFault = null; stub.dropApi = false; stub.dropToken = false; stub.onApiRequest = null;
    stub.invoiceFault = null; stub.loseInvoiceAnswer = false; stub.salesTax = null; stub.afterInvoiceMade = null; stub.beforeVoid = null; stub.quirks = defaultQuirks(); answered.clear();
    issued = 0; queries = 0; stub.calls.length = 0; stub.customers = []; stub.types = []; stub.companyName = "Stub Boosters";
    stub.invoices = []; stub.items = []; stub.accounts = []; stub.preferences = null; stub.itemFault = null; stub.loseItemAnswer = false; stub.beforeItemUpdate = null; stub.itemUpdateKeeps = null; stub.failItems = false; stub.failAccounts = false; stub.beforeItemsAnswer = null; stub.oddItemAnswer = null; stub.refuseInQuery = false; stub.oddInvoiceAnswer = null; stub.oddRosterAnswer = null; stub.rateLimitNext = 0; stub.failNext = 0; stub.apiDelayMs = 0; stub.peakApi = 0;
    stub.codes.clear(); stub.accessTokens.clear(); stub.refreshTokens.clear(); stub.failToken = null; stub.failQueryFrom = null; stub.tid = null; stub.nullQueryBody = false; stub.failRevoke = false; stub.revokeDelayMs = 0; stub.tokenDelayMs = 0; stub.queryDelayMs = 0; stub.companyInfoDelayMs = 0; stub.refreshExpiresIn = 8_640_000;
  };
  stub.close = () => new Promise<void>((r) => server.close(() => r()));
  return stub;
}

/** A connection row as if an Admin had connected a company: sealed tokens the stub accepts. */
export async function seedConnected(stub: QboStub, o: { realmId?: string; accessExpiresInMs?: number; refreshExpiresInMs?: number; connectedBy?: string | null } = {}) {
  const box = secretBox();
  const secret = box.seal("stub-secret", "qbo:client-secret"), access = box.seal("at-seed", "qbo:access-token"), refresh = box.seal("rt-seed", "qbo:refresh-token");
  stub.accessTokens.add("at-seed"); stub.refreshTokens.add("rt-seed");
  const now = Date.now();
  await db.insert(qboConnection).values({
    environment: "sandbox", connectMode: "own_app", tokenMode: "own_app", clientId: "stub-client-id", clientSecretCiphertext: secret.ciphertext, clientSecretKeyId: secret.keyId,
    realmId: o.realmId ?? "9130000000000001", companyName: stub.companyName,
    accessTokenCiphertext: access.ciphertext, accessTokenKeyId: access.keyId, accessExpiresAt: new Date(now + (o.accessExpiresInMs ?? 3_600_000)),
    refreshTokenCiphertext: refresh.ciphertext, refreshTokenKeyId: refresh.keyId, refreshExpiresAt: new Date(now + (o.refreshExpiresInMs ?? 100 * 86_400_000)),
    connectedAt: new Date(now), connectedBy: o.connectedBy ?? null, lastTokenRefreshAt: new Date(now),
  });
}

export const FZN_SHAPE = { kind: "layered", familyTypeId: "1", studentTypeId: "3", parentTypeId: "2" } as const;

/** A small company shaped like FZN's: Family at the top, Parent and Student under it, School and Vendor beside them. */
export function fznCompany() {
  const type = (Id: string, Name: string) => ({ Id, Name, Active: true });
  const c = (Id: string, DisplayName: string, typeId: string | null, extra: Record<string, unknown> = {}) => ({
    Id, DisplayName, Active: true, SyncToken: "0", MetaData: { LastUpdatedTime: "2026-11-01T12:00:00-06:00" },
    ...(typeId ? { CustomerTypeRef: { value: typeId } } : {}), ...extra,
  });
  const under = (id: string) => ({ ParentRef: { value: id }, Job: true });
  return {
    types: [type("1", "Family"), type("2", "Parent"), type("3", "Student"), type("4", "School"), type("5", "Vendor")],
    customers: [
      c("10", "Rivera Family", "1"),
      c("11", "Ana Rivera", "2", { ...under("10"), PrimaryEmailAddr: { Address: " Ana@Example.com " }, PrimaryPhone: { FreeFormNumber: "555-0101" } }),
      c("12", "Leo Rivera", "3", under("10")),
      c("20", "Chen Family", "1"),
      c("21", "Mei Chen", "2", under("20")),
      c("30", "Lincoln High", "4", { PrimaryEmailAddr: { Address: "office@lincoln.example" }, PrimaryPhone: { FreeFormNumber: "555-0199" } }),
      c("40", "Old Family", "1", { Active: false }),
      c("50", "Stray Student", "3"),
      c("60", "No Type At All", null, { PrimaryEmailAddr: { Address: "untyped@example.com" }, PrimaryPhone: { FreeFormNumber: "555-0160" } }),
    ],
  };
}
