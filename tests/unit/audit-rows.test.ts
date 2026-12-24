import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * Every create, update and delete is recorded (v1 spec §13.1, docs/conformance.md row 13.1). This reads every file
 * under src/ and finds each write to the database: a drizzle `.insert(t)`, `.update(t)` or `.delete(t)` on a table of
 * src/lib/db/schema.ts, and an INSERT, UPDATE or DELETE written as SQL. Each must sit in a function that writes an audit
 * row (`writeAudit`, or a call to a function that does), or in a helper that runs inside its caller's work and is called
 * only from such functions: one the file keeps to itself, or one that takes the caller's transaction (a `Tx`). Anything
 * else is named in NOT_AUDITED with why.
 *
 * It is a heuristic. It follows calls by name, within a file and through named imports; it can't tell that a helper's
 * caller wrote its audit row in the same transaction, or that a function's audit row covers each write in it. What it
 * does catch is a new write in a function that writes no audit row at all, which the write's own test may not.
 */

const files = (dir: string): string[] => readdirSync(path.resolve(dir), { recursive: true }).map(String)
  .filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f.replaceAll("\\", "/")}`);

/**
 * Writes that are not the club's records, so an audit row for each would only bury the ones that are: file#function,
 * and why. A change here is a decision, like an entry in ACTION_NAMES.
 */
const NOT_AUDITED: Record<string, string> = {
  "src/lib/push/queue.ts#queueParentPush": "a push queued beside a reminder email whose send is audited by its job (volunteer.reminders.sent, season.due_reminders.sent); the pushes' own sending is audited, push.sent",
  // The count of calls to QuickBooks, and the note of a roster read under way (docs/agents/quickbooks-writes.md).
  "src/plugins/quickbooks/connection/call-counts.ts#writeCallCounts": "how many calls the portal made to QuickBooks in a UTC day, with nobody and nothing named: not a record of anyone's, and an audit row for each save would only bury the log",
  "src/plugins/quickbooks/books/refresh-ask.ts#noteRosterTry": "when the roster read under way started, for the worker's wait between its tries: the read's own run is audited (roster.refresh, roster.refresh.failed)",
  "src/plugins/quickbooks/books/refresh-ask.ts#rosterReadMayGo": "the same note, dated too far ahead by a clock since put right, brought back to now so that the wait ends",
  // Caches for the Health page: what an outside service last answered, or what a job last did.
  "src/plugins/documenso/settings.ts#patchStatus": "a cache: when Documenso last answered, failed or sent a webhook, for the Health page",
  "src/lib/jobs/marks.ts#markJob": "a cache: when the volunteer reminders, the buy-out check, the welcome emails and the sweep of expired passkey challenges last ran, and their counts, for the Health page; what they send or change is audited",
  // The library's own rows past their life.
  "src/lib/jobs/cleanup.ts#sweepExpiredChallenges": "Better Auth's parent verification rows past their expiry (the passkey library's challenges, slice SI-7a), swept at every wake so a flood of challenges can't outlive five minutes; the library's rows, not the club's, counted in the worker's mark, and the daily clean-up's delete of the same rows is audited (cleanup.run)",
  // The outside calendars plugin's reads (its spec, section 9: not audited, Health holds them).
  "src/plugins/outside-calendars/job.ts#begin": "a claim: a read of an outside calendar begun, counted as failed until it works; what staff do to a calendar is audited (outside_calendar.*)",
  "src/plugins/outside-calendars/job.ts#noteFailure": "a cache: the code of a calendar's last failed read, for the Health page",
  "src/plugins/outside-calendars/job.ts#putCopy": "a cache: the rows of that copy, written inside replaceCopy()'s transaction or, when staff add a calendar or change its address, inside the audited one of src/plugins/outside-calendars/staff.ts",
  "src/plugins/outside-calendars/job.ts#replaceCopy": "a cache: the copy of a public calendar's events replaced by the worker, with when it was read; nobody decides it and it names no family",
  // The Square store plugin's (the store spec's slice P1).
  "src/plugins/square/connection.ts#markSquareFailure": "a cache: the code of Square's last failed call, for the Health page and Square's row on Integrations; cleared by the next connect or token renewal",
  "src/plugins/square/connection.ts#markUnreadDues": "a cache: the code of Square's last failed call, for the Health page and Square's row on Integrations; cleared by the next connect or token renewal",
  "src/plugins/square/connection.ts#lockedRow": "the Square connection's one row made with its defaults, empty, the first time anything reads it to write: what is then written into it is audited (square.connect_way.saved, square.app.saved, store.connected, store.disconnected)",
  "src/plugins/square/connection.ts#beginSquareConnect": "a connect's single-use state (its hash, for whom and until when), as QuickBooks' connect keeps one; the connect it finishes is audited (store.connected, or square.connect.refused)",
  "src/plugins/square/connection.ts#renew": "the seller's access token renewed before it expires, sealed in place of the old: upkeep of the connection an Admin made (store.connected), which nobody decides",
  "src/plugins/square/checkout.ts#beginSquareCheckout": "the Square payment link made for an order the core's checkout just placed (store.order.placed), kept so the read-back asks only about the portal's own orders; the core audits the page it keeps (store.order.payment_page)",
  "src/plugins/square/dues.ts#kept": "the Square payment link made for a dues payment the core just started (dues.payment.started), kept so the read-back asks only about the portal's own; the core audits the page it keeps (dues.payment.payment_page)",
  "src/lib/connect/relay.ts#markRelay": "a cache: when Boosters Rocket Connect last answered or failed, with a fixed word, for the Health page; it is written by every signed call, the registration's check (a read, audited nowhere, as Health's own reads are) included",
  "src/lib/backups/offsite.ts#recordOffsite": "the worker's mark of one off-site copy of a backup (whether it reached the club's storage), on its request and its backup's row, for Settings, Backups and the Health page; setting off-site copies up, changing, testing and stopping them are audited, and the agent's own request was its record",
  "src/lib/parents/breach-mark.ts#markBreachCheck": "a cache: when the password breach service last answered or failed, with a short code, for the Health page; each password chosen is audited (parent.password.set, with whether it was checked)",
  // A parent's own reading, which AGENTS.md says is never audited.
  "src/lib/messages/parent.ts#markRead": "that a parent has read a club message, and which version, kept for their own Home card and New marks; a parent viewing what is theirs is not audited (club messages, spec section 10)",
  // Rows a page load makes so that something has an id: nothing is sent or signed.
  "src/lib/forms/my-forms.ts#loadMyForms": "a placeholder: the family's signature requests are made, not opened and with nothing sent, the first time its Forms page is read, so each has an id; the open that makes a document is audited (form.document.create)",
  // A session's own upkeep.
  "src/lib/parents/sessions.ts#renewParentSession": "a session's expiry pushed forward while the parent keeps using it, and (since SI-5b) the expiry and last use of the remembered device it names with it; signing in, signing out, ending sessions and remembering and forgetting devices are audited",
  // A parent's own answer to an offer.
  "src/lib/store/bag.ts#addToBag": "a family's own store bag, which grants, charges and holds nothing (both guardians see the same one); checking it out is audited (store.order.placed), with every line it held",
  "src/lib/store/bag.ts#takeCodeOut": "a family's own store bag, as addToBag: its discount code is taken out of it, and the checkout that uses one is audited (store.order.placed)",
  "src/lib/store/bag.ts#setBagQuantity": "a family's own store bag, as addToBag: changing or taking out a line holds nothing and charges nothing; its checkout is audited",
  "src/lib/parents/passkey-offer.ts#declinePasskeyOffer": "a parent's own answer to the passkey offer on Home, kept so it comes back at most once a month on a device and not after the third: it grants and removes nothing, like the install hint's dismissal, and adding a passkey from the offer is audited by the add (parent.passkey.add)",
  // Rate-limit counts.
  "src/lib/parents/rate-limit.ts#takeRateLimitPlace": "rate-limit counts: one row per try, cleaned up when they expire (CLEANED_TABLES); a refusal is audited by its caller",
  "src/lib/parents/rate-limit.ts#giveBackRateLimit": "rate-limit counts: a right password's try gives its own row back (password-signin.ts), so only wrong tries stay counted; the sign-in it goes on to is audited",
  "src/plugins/quickbooks/store/products.ts#saveProduct": "a store item's QuickBooks product, written only inside the item's own save (src/lib/store/catalog.ts#saveItem, through the slot store.itemProducts, given its Tx), whose store.item.saved row carries the product before and after",
  // The books' own numbers, kept as last answered.
  "src/plugins/quickbooks/store/counts.ts#countsLeft": "a cache: QuickBooks' own count of an item, kept with when it was asked for, so an older answer never takes its place; the order it decides is audited (store.order.placed), and so is a whole read (store.catalog.read)",
  // Claims: a row held so that two requests or two runs never do one thing twice.
  "src/lib/forms/requests.ts#claim": "a claim: holds a request while an open makes its document (preparing_at); the open is audited",
  "src/lib/forms/requests.ts#release": "a claim: lets go of the hold above",
  "src/plugins/quickbooks/sandbox-check/writes.ts#closeUnmade": "a claim: the check of the portal's requests marks a record it listed and never made; the run is audited at its start and end",
  "src/plugins/quickbooks/sandbox-check/writes.ts#noteCloseFailed": "a claim: the same check notes a record it couldn't make inactive, to try again at its next run",
  "src/plugins/quickbooks/books/contact-take-in.ts#takeInAsksForARead": "a claim: when the take-in of contact details last asked the worker for a roster read, so it asks at most once an hour; the read is audited (roster.refresh), and so is the take-in (parent.details.taken_in)",
  // Setup's and the connection's own progress, before the thing they lead to is done (and audited).
  "src/lib/setup/state.ts#updateSetupState": "which step of the first-run setup is showing; what the steps save (the first Admin, the keys) is audited",
  // A staff set-up's writes, whose audit row is written by the transaction they are handed to (issue #442).
  "src/lib/staff/signin/setup.ts#setUpStaffPasskey": "a set-up's passkey, written inside the transaction of the way that lets the set-up through (SetUpWay.complete, src/lib/staff/signin/setup.ts), which this scan can't follow since it is handed in: a link's writes staff.signin.set_up, and setup's own session staff.signin.back_in or staff.signin.first_admin, all held by tests/integration/staff-passkey.test.ts, staff-password.test.ts, staff-back-in.test.ts and staff-first-admin.test.ts",
  "src/lib/staff/signin/setup-password.ts#finishStaffPassword": "a set-up's password and app, written as setUpStaffPasskey's passkey is",
  "src/lib/staff/signin/authenticator.ts#makeStaffBackupCodes": "backup codes made in the caller's transaction: a set-up's (as finishStaffPassword's), or a change on Your account, audited by changing() (src/lib/staff/signin/account.ts)",
  // The import of the app's records from the roster cache (src/plugins/quickbooks/links/roster-import.ts#importInto) left this list
  // in stage 3's slice 10: its one caller under src/, "Create a family from this" (src/plugins/quickbooks/books/no-family.ts), writes
  // its audit row (accounting.family.from_customer) in the same transaction, so the scan covers it.
};

type Unit = { key: string; exported: boolean; takesTx: boolean; calls: Set<string>; callers: Set<string>; writes: string[] };

function scan(): Map<string, Unit> {
  // The tables of the schema: each pgTable, and the Better Auth tables, made inside authTables() and exported one by one.
  const tables = new Set([...readFileSync(path.resolve("src/lib/db/schema.ts"), "utf8").matchAll(/export const (\w+) = (?:pgTable\(|(?:staff|parent)Auth\.\w+;)/g)].map((m) => m[1]!));
  const SQL_WRITE = /^\s*(insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i;
  const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
    ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);
  const nameOf = (fn: ts.FunctionLikeDeclaration): string | null => {
    if (fn.name) return fn.name.getText();
    let p = fn.parent;
    while (p && (ts.isCallExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p))) p = p.parent;
    return p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) ? p.name.getText() : null;
  };
  const exported = (fn: ts.Node) => {
    let n = fn;
    while (!ts.isSourceFile(n.parent)) n = n.parent;
    return ts.isExportAssignment(n) || (ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
  };
  const resolve = (from: string, spec: string): string | null => {
    const base = spec.startsWith("@/") ? `src/${spec.slice(2)}` : spec.startsWith(".") ? path.posix.join(path.posix.dirname(from), spec) : null;
    return base === null ? null : [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => existsSync(path.resolve(f))) ?? null;
  };

  const units = new Map<string, Unit & { names: Set<string>; file: string }>();
  const importsOf = new Map<string, Map<string, string>>();
  for (const file of files("src")) {
    const sf = ts.createSourceFile(file, readFileSync(path.resolve(file), "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const imports = new Map<string, string>();
    for (const s of sf.statements) {
      if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
      const bindings = s.importClause?.namedBindings;
      const target = resolve(file, s.moduleSpecifier.text);
      if (target && bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) imports.set(el.name.text, `${target}#${(el.propertyName ?? el.name).text}`);
    }
    importsOf.set(file, imports);
    const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
    const unitFor = (fn: ts.FunctionLikeDeclaration) => {
      const key = `${file}#${nameOf(fn) ?? `(line ${line(fn)})`}`;
      if (!units.has(key)) {
        units.set(key, { key, file, exported: exported(fn), names: new Set(), calls: new Set(), callers: new Set(), writes: [],
          takesTx: fn.parameters.some((p) => /\bTx\b/.test(p.type?.getText() ?? "")) });
      }
      return units.get(key)!;
    };
    const walk = (n: ts.Node, fn: ts.FunctionLikeDeclaration | null) => {
      const inside = fn ?? (isFn(n) ? n : null);
      const unit = inside ? unitFor(inside) : null;
      const write = (what: string) => {
        if (!unit) throw new Error(`${file}:${line(n)} writes to the database outside any function (${what}): this test can't say whose audit row covers it.`);
        unit.writes.push(`${what} (line ${line(n)})`);
      };
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        if (unit && ts.isIdentifier(callee)) unit.names.add(callee.text);
        if (ts.isPropertyAccessExpression(callee) && ["insert", "update", "delete"].includes(callee.name.text) && n.arguments.length === 1) {
          const [table] = n.arguments;
          if (table && ts.isIdentifier(table) && tables.has(table.text)) write(`${callee.name.text} ${table.text}`);
        }
      }
      if (ts.isTaggedTemplateExpression(n) && n.tag.getText() === "sql") {
        const text = ts.isNoSubstitutionTemplateLiteral(n.template) ? n.template.text : n.template.head.text;
        if (SQL_WRITE.test(text)) write(text.trim().split(/\s+/).slice(0, 3).join(" "));
      }
      n.forEachChild((c) => walk(c, inside));
    };
    walk(sf, null);
  }
  // Calls by name: to a function of the same file, or to one imported by name.
  for (const u of units.values()) {
    const imports = importsOf.get(u.file)!;
    for (const name of u.names) {
      const key = units.has(`${u.file}#${name}`) ? `${u.file}#${name}` : imports.get(name);
      if (key) { u.calls.add(key); units.get(key)?.callers.add(u.key); }
    }
  }
  return units;
}

const units = scan();
const AUDIT = "src/lib/audit/log.ts#writeAudit";

/** Functions that write an audit row: they call writeAudit, or a function that does. */
function auditing(): Set<string> {
  const out = new Set([AUDIT]);
  for (let more = true; more;) {
    more = false;
    for (const u of units.values()) if (!out.has(u.key) && [...u.calls].some((c) => out.has(c))) { out.add(u.key); more = true; }
  }
  return out;
}

/** And the helpers that run inside their callers' work, when every caller is covered. */
function covered(): Set<string> {
  const out = auditing();
  for (let more = true; more;) {
    more = false;
    for (const u of units.values()) {
      if (out.has(u.key) || !(u.takesTx || !u.exported) || u.callers.size === 0 || ![...u.callers].every((c) => out.has(c))) continue;
      out.add(u.key); more = true;
    }
  }
  return out;
}

describe("every write to the database has its audit row", () => {
  const writing = [...units.values()].filter((u) => u.writes.length > 0);
  const ok = covered();

  it("finds the writes in the source", () => {
    expect(writing.length).toBeGreaterThan(120);
    // A few of each kind: a drizzle write in an audited function, one in a helper given the caller's transaction, and SQL.
    for (const known of ["src/lib/parents/people.ts#blockPerson", "src/lib/forms/consent.ts#recordConsent", "src/lib/parents/switches.ts#setWelcome", "src/lib/parents/sessions.ts#endParentSessions",
      // A Better Auth table, exported one by one from authTables() rather than made with pgTable.
      "src/lib/parents/sessions.ts#renewParentSession"]) {
      expect(writing.map((u) => u.key), known).toContain(known);
    }
    expect(auditing().has("src/lib/parents/people.ts#blockPerson")).toBe(true);
    // Given the caller's transaction, and called only from functions that write an audit row.
    for (const helper of ["src/lib/forms/consent.ts#recordConsent", "src/lib/parents/sessions.ts#endParentSessions"]) expect(ok.has(helper), helper).toBe(true);
  });

  it("each sits in a function that writes an audit row, in a helper only such functions call, or is named on purpose", () => {
    const unrecorded = writing.filter((u) => !ok.has(u.key) && !Object.hasOwn(NOT_AUDITED, u.key)).map((u) => `${u.key}: ${u.writes.join(", ")}`);
    expect(unrecorded, `These functions write to the database and nothing they are part of writes an audit row (writeAudit in the same transaction). `
      + `Write one, or, if the rows are not the club's records (a cache, a claim, a count), name the function in NOT_AUDITED with why:\n${unrecorded.join("\n")}`).toEqual([]);
  });

  it("names nothing that no longer writes, or that writes its audit row now", () => {
    const stale = Object.keys(NOT_AUDITED).filter((key) => !units.get(key)?.writes.length || ok.has(key));
    expect(stale, "Take these out of NOT_AUDITED: they write nothing, or are covered by an audit row now").toEqual([]);
  });
});
