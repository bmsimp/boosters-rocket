import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { QBO_CALL_KINDS, QBO_CALL_REASONS } from "@/lib/db/schema";
import { METERED_KINDS, REASON_WORDS } from "@/plugins/quickbooks/calls-line";

/**
 * A tripwire: every request to the QuickBooks data API is counted (counted(), src/plugins/quickbooks/connection/call-counts.ts).
 * It reads the source as a syntax tree, so comments and strings don't count and a request split over lines does.
 *
 * - The API's addresses are named only in endpoints.ts, and read (`.api`) only by the client.
 * - In the QuickBooks plugin, `fetch` is named only as a call that is the whole of the function handed to counted(), but
 *   for the few requests in NOT_THE_API, each to Intuit's sign-in. Any other mention (an alias, a wrapper) fails, and
 *   so does another way to send a request.
 * - Every request to the API is made in the client and no other module calls counted(), so nothing else can send one.
 *
 * A new request: wrap its fetch in counted(), with its kind. Never add it to NOT_THE_API unless it isn't to the data API.
 */
const PLUGIN = "src/plugins/quickbooks/";
const CLIENT = `${PLUGIN}connection/client.ts`, ENDPOINTS = `${PLUGIN}connection/endpoints.ts`, COUNTS = `${PLUGIN}connection/call-counts.ts`;
/** Requests that are not to the data API, by file and the function that makes each: Intuit's sign-in, never metered. */
const NOT_THE_API = [`${CLIENT}#tokenRequest`, `${PLUGIN}connection/connection.ts#revokeAtIntuit`, `${PLUGIN}connection/discovery.ts#readDocument`];

const sources = readdirSync(path.resolve("src"), { recursive: true }).map((f) => `src/${String(f).replaceAll("\\", "/")}`)
  .filter((f) => /\.tsx?$/.test(f)).map((file) => ({ file, text: readFileSync(path.resolve(file), "utf8") }));

const tree = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** The name of the function declaration a node is in, or "". */
function functionOf(node: ts.Node): string {
  for (let n: ts.Node | undefined = node; n; n = n.parent) if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
  return "";
}

/** Whether this fetch call is all that a function handed to counted() as its second argument does. */
function isCounted(call: ts.Node): boolean {
  const fn = call.parent;
  if (!ts.isArrowFunction(fn) || fn.body !== call || fn.parameters.length > 0) return false;
  const outer = fn.parent;
  return ts.isCallExpression(outer) && ts.isIdentifier(outer.expression) && outer.expression.text === "counted" && outer.arguments[1] === fn && outer.arguments.length === 2;
}

const SENDERS = new Set(["XMLHttpRequest", "sendBeacon", "undici", "axios", "WebSocket"]);
const SEND_MODULES = /^(node:)?(https?|http2|net|tls)$|^(undici|axios|got|node-fetch)$/;

/** Every request a module of the plugin makes: how many are counted, the others by function, and anything else that could send one. */
function requestsIn(file: string, text: string) {
  const found = { counted: 0, plain: [] as string[], odd: [] as string[] };
  const walk = (n: ts.Node) => {
    if (ts.isIdentifier(n) && n.text === "fetch") {
      const call = n.parent;
      if (!ts.isCallExpression(call) || call.expression !== n) found.odd.push(`fetch named and not called, in ${functionOf(n) || file}`);
      else if (isCounted(call)) found.counted++;
      else found.plain.push(`${file}#${functionOf(n)}`);
    }
    if (ts.isStringLiteralLike(n) && (n.text === "fetch" || SEND_MODULES.test(n.text))) found.odd.push(`"${n.text}"`);
    if (ts.isIdentifier(n) && SENDERS.has(n.text)) found.odd.push(n.text);
    if (ts.isNewExpression(n) && n.expression.getText() === "Request") found.odd.push("new Request");
    ts.forEachChild(n, walk);
  };
  walk(tree(file, text));
  return found;
}

describe("every request to the QuickBooks data API is counted", () => {
  const plugin = sources.filter((s) => s.file.startsWith(PLUGIN));

  it("no module of the plugin sends a request that isn't counted, but Intuit's sign-in's", () => {
    const all = plugin.map((s) => ({ file: s.file, ...requestsIn(s.file, s.text) }));
    expect(all.flatMap((f) => f.plain).sort()).toEqual([...NOT_THE_API].sort());
    expect(all.flatMap((f) => f.odd.map((o) => `${f.file}: ${o}`))).toEqual([]);
    // The reads' one and the writes' five (a new store item's is the fifth). A new one is counted here on purpose.
    expect(all.filter((f) => f.counted > 0).map((f) => [f.file, f.counted])).toEqual([[CLIENT, 6]]);
  });

  it("the API's addresses are known to the client alone", () => {
    expect(sources.filter((s) => /quickbooks\.api\.intuit\.com|\/v3\/company/.test(stripped(s.file, s.text))).map((s) => s.file).sort()).toEqual([CLIENT, ENDPOINTS].sort());
    expect(sources.filter((s) => /qboEndpoints\(\)\s*\.api|\bapi\s*\[\s*\w+(\.\w+)?\.environment\s*\]|\{[^}]*\bapi\b[^}]*\}\s*=\s*qboEndpoints\(/.test(stripped(s.file, s.text))).map((s) => s.file)).toEqual([CLIENT]);
  });

  it("only the client counts, and only counted() adds to the counts", () => {
    expect(sources.filter((s) => /\/call-counts"/.test(stripped(s.file, s.text))).map((s) => s.file)).toEqual([CLIENT]);
    expect(stripped(COUNTS, sources.find((s) => s.file === COUNTS)!.text)).not.toMatch(/export (async )?function (count|add)\b/);
  });

  it("no call works its reason out, and every reason is one of the list", () => {
    const client = stripped(CLIENT, sources.find((s) => s.file === CLIENT)!.text);
    expect([...client.matchAll(/reason: ([\w."]+)/g)].map((m) => m[1]).filter((r) => !/^Qbo(Call|Write)Reason$/.test(r!))).toEqual(Array(6).fill("o.reason"));
    // The two option types require it: an optional one, or a default, would let a new caller leave it out.
    expect(client.match(/\breason: Qbo(Call|Write)Reason;/g)).toEqual(["reason: QboCallReason;", "reason: QboWriteReason;"]);
    expect(client).not.toMatch(/reason\?:|o: Qbo\w+Options = \{\}/);
    expect(stripped(COUNTS, sources.find((s) => s.file === COUNTS)!.text)).not.toMatch(/\.stack\b|captureStackTrace/);
    expect(QBO_CALL_REASONS as readonly string[]).not.toContain("other"); // there is no reason to fall back on
  });

  it("a store order's calls, whoever makes them, are the store orders'", () => {
    const store = stripped("x.ts", sources.find((s) => s.file === `${PLUGIN}store/writes.ts`)!.text);
    expect([...new Set([...store.matchAll(/reason: "(\w+)"/g)].map((m) => m[1]))]).toEqual(["store_orders"]);
    // The family's money is never the store's, even where it holds a store order's invoice.
    expect(stripped("x.ts", sources.find((s) => s.file === `${PLUGIN}money/family-money.ts`)!.text)).not.toContain("store_");
  });

  it("every call for the store's items, and only those, is the store items'", () => {
    for (const file of ["store/catalog.ts", "store/counts.ts", "store/item-change.ts", "store/item-create.ts", "store/item-retire.ts"]) {
      const store = stripped("x.ts", sources.find((s) => s.file === `${PLUGIN}${file}`)!.text);
      expect([...new Set([...store.matchAll(/reason: "(\w+)"/g)].map((m) => m[1]))], file).toEqual(["store_items"]);
    }
    expect(sources.filter((s) => s.file.startsWith(PLUGIN) && /reason: "store_items"/.test(stripped(s.file, s.text))).map((s) => s.file).sort())
      .toEqual([`${PLUGIN}store/catalog.ts`, `${PLUGIN}store/counts.ts`, `${PLUGIN}store/item-change.ts`, `${PLUGIN}store/item-create.ts`, `${PLUGIN}store/item-retire.ts`]);
  });

  it("every kind but a write is one Intuit meters, and every reason has words", () => {
    expect([...METERED_KINDS, "write"].sort()).toEqual([...QBO_CALL_KINDS].sort());
    expect(Object.keys(REASON_WORDS).sort()).toEqual([...QBO_CALL_REASONS].sort());
  });

  describe("the scan refuses what it must", () => {
    const of = (text: string) => requestsIn("x.ts", text);
    it("takes a counted request, over one line or many", () => {
      expect(of(`async function a() { await counted({ kind: "write" }, () => fetch(url, { method: "GET" })); }`)).toEqual({ counted: 1, plain: [], odd: [] });
      expect(of(`async function a() { await counted(call, () =>\n  fetch(url,\n { method: "GET" })); }`)).toEqual({ counted: 1, plain: [], odd: [] });
      expect(of(`// fetch(url)\nconst words = "we fetch(it) daily";`)).toEqual({ counted: 0, plain: [], odd: [] });
    });
    it.each([
      `async function a() { return fetch(url); }`,
      `async function a() { return counted(call, async () => { await fetch(other); return fetch(url); }); }`,
      `async function a() { return counted(fetch(url), () => other()); }`,
      `async function a() { return notcounted(call, () => fetch(url)); }`,
      `const send = fetch; send(url);`,
      `const send = globalThis.fetch(url);`,
      `const send = globalThis["fetch"];`,
      `send(url, { fetch });`,
      `import { request } from "node:https";`,
      `import { request } from "undici";`,
      `const r = new Request(url);`,
    ])("refuses %s", (text) => {
      const r = of(text);
      expect(r.plain.length + r.odd.length).toBeGreaterThan(0);
    });
  });
});

/** A module's code without its comments (a `//` after a colon is an address), types kept. */
function stripped(_file: string, text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}
