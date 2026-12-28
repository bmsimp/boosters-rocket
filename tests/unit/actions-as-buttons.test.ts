import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * The owner's rule of 2026-12-28 (docs/agents/ui.md, "Actions are buttons"; issue #507): anything a person presses to
 * go somewhere or do something looks like a button (`Button`, `LinkButton`, and `BackButton` for the way back). A bare
 * `<a>` or `<Link>` stands only where it is one of these, and this test reads every screen's markup to hold it:
 *  - words inside a sentence, with more of the sentence right before or after them;
 *  - a record's own name in a table's cell, a list of facts or a list row's title;
 *  - a part of a drawn control with its own look: navigation, a segmented choice, a store item's card, a setup's steps.
 * `.link-line`, a plain link made tall enough to press, is gone, and refused by name. What a component draws inside
 * itself is read in its own file.
 */
const ROOTS = ["src/app", "src/plugins"];
/** The controls a link may be drawn as, by class: each looks like the control it is. */
const CONTROLS = /(?<![\w-])(?:btn|icon-btn|connected-option|store-item|skip-link|account|powered-by|list-link|matrix-link)(?![\w-])/;
/** The menus, and a setup's numbered steps or a page's list of its parts, drawn as steps. */
const HOLDERS = /(?<![\w-])(?:more-menu|setup-progress|mail-steps|ds-toc|rail-top)(?![\w-])/;
const GALLERY = "src/app/staff/(app)/settings/design-system/gallery.tsx";
/** The rest, each with why: "file: words", the words as the source writes them (their first 60 letters). */
const EXEMPT = new Map<string, string>([
  ["src/app/components/ui/button.tsx: {children}", "LinkButton itself, which wears its class from a variable"],
  ["src/app/components/top-nav.tsx: {icon && {icon}}{link.label}", "the staff rail's own link, drawn inside its <nav>"],
  ["src/app/components/tiptap/tiptap-ui/search-and-replace/search-and-replace.tsx: Learn about regular expressions", "the editor's own toolbar: more reading, on an outside page"],
  ["src/app/(parent)/family/guardian-asks.tsx: {WRITE_TO_THE_CLUB}", "the end of a sentence made of constants: \"Questions? Write to the club.\""],
  ["src/app/(parent)/store/orders/[orderId]/page.tsx: {sent.tracking}", "a parcel's own number, on the carrier's page, after \"Tracking number:\""],
  // A record's name in a cell, drawn by a helper the table's cells call.
  ["src/app/staff/(app)/payments/page.tsx: {row.family.name}", "a family's name in Dues payments' table"],
  ["src/app/staff/(app)/store/orders/page.tsx: {o.familyName}", "a family's name in Store orders' table"],
  ["src/plugins/quickbooks/families/families-page.tsx: {name}", "a family's name in the roster's tables"],
  ["src/app/staff/(app)/seasons/[id]/requirements/[requirementId]/page.tsx: {x.eventName}", "an event's name in the list of shifts that count"],
  [`${GALLERY}: {name}`, "the gallery's sample of the Settings rail"],
  [`${GALLERY}: See the whole season`, "the gallery's \"Don't\""],
  [`${GALLERY}: Connect a different company`, "the gallery's \"Don't\""],
]);

type Found = { line: number; words: string; why: "link-line" | "bare" };
type Jsx = ts.JsxElement | ts.JsxSelfClosingElement;

const opening = (n: Jsx) => (ts.isJsxElement(n) ? n.openingElement : n);
const attr = (n: Jsx, name: string): string => {
  for (const a of opening(n).attributes.properties) {
    if (ts.isJsxAttribute(a) && a.name.getText() === name) return a.initializer ? a.initializer.getText().replace(/^["']|["']$/g, "") : "";
  }
  return "";
};
const wordsOf = (n: Jsx): string => (ts.isJsxElement(n) ? n.children.map((c) => c.getText()).join("").replace(/<[A-Z]\w*[^>]*\/>|<\/?[a-z]+[^>]*>/g, "").replace(/\s+/g, " ").trim() : "");

/** Text with its entities read as what they draw, and its spaces made one. */
const read = (text: string) => text.replace(/&[a-z]+;/g, "'").replace(/\s+/g, " ").trim();

/** Whether what stands right beside this node is more of its own sentence: after a colon, only words that carry it on in small letters. */
function besideProse(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent || !(ts.isJsxElement(parent) || ts.isJsxFragment(parent))) return false;
  const siblings = parent.children.filter((c) => !(ts.isJsxText(c) && read(c.text) === "") && c.getText() !== '{" "}');
  const at = siblings.indexOf(node as ts.JsxChild);
  const before = siblings[at - 1], after = siblings[at + 1];
  if (before && ts.isJsxText(before) && (/[^.!?:·]$/.test(read(before.text)) || (/:$/.test(read(before.text)) && /^[a-z]/.test(read(wordsOf(node as Jsx))))) && /[a-z]/i.test(before.text)) return true;
  return Boolean(after && ts.isJsxText(after) && /^,? ?[a-z]/.test(read(after.text)));
}

/** A link inside a sentence, a choice (`linker ? <Link/> : "…"`) and a fragment looked through. */
function inSentence(link: ts.Node): boolean {
  for (let n = link; ; n = n.parent) {
    if (besideProse(n)) return true;
    const p = n.parent;
    if (!p || !(ts.isJsxExpression(p) || ts.isConditionalExpression(p) || ts.isParenthesizedExpression(p) || ts.isBinaryExpression(p) || ts.isJsxFragment(p))) return false;
  }
}

/** A record's own name where records are listed: read from the record (never words written here or a constant's), in a cell, a fact or a row's title. */
function recordName(link: Jsx): boolean {
  if (!ts.isJsxElement(link)) return false;
  const first = link.children.find((c) => !(ts.isJsxText(c) && read(c.text) === ""));
  if (!first) return false;
  if (ts.isJsxText(first) || (ts.isJsxExpression(first) && /^\{(?:[A-Z][A-Z_]+\b|[^}]*\? *"(?:Open|See|Pick|Compare)\b)/.test(first.getText()))) return false;
  for (let n: ts.Node = link; n.parent; n = n.parent) {
    if (ts.isPropertyAssignment(n) && ["cell", "value"].includes(n.name.getText())) return true;
    if (ts.isJsxAttribute(n)) return n.name.getText() === "title";
  }
  return false;
}

function drawnAsControl(link: Jsx): boolean {
  const drawn = attr(link, "className");
  if (CONTROLS.test(drawn) || drawn.startsWith("{buttonClass(")) return true;
  for (let n: ts.Node = link; n; n = n.parent) {
    if (ts.isJsxElement(n) && (n.openingElement.tagName.getText() === "nav" || HOLDERS.test(attr(n, "className")))) return true;
  }
  return false;
}

/** Every link in this markup that ought to be a button. */
export function bareLinks(text: string, name = "sample.tsx"): Found[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Found[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const line = file.getLineAndCharacterOfPosition(n.getStart()).line + 1, tag = opening(n).tagName.getText();
      if (/\blink-line\b/.test(attr(n, "className"))) found.push({ line, words: wordsOf(n), why: "link-line" });
      else if ((tag === "a" || tag === "Link") && !drawnAsControl(n) && !recordName(n) && !inSentence(n)) found.push({ line, words: wordsOf(n), why: "bare" });
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return found;
}

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = path.join(dir, n);
  return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : [];
});
const all = () => ROOTS.flatMap(files).flatMap((f) => {
  const where = f.split(path.sep).join("/");
  return bareLinks(readFileSync(f, "utf8"), f).map((x) => ({ ...x, key: `${where}: ${x.words.slice(0, 60)}`, said: `${where}:${x.line}: ${x.why === "link-line" ? "(link-line) " : ""}${x.words.slice(0, 90)}` }));
});

describe("actions are buttons", () => {
  const found = all();

  it("no screen has a bare link outside a sentence, a record's name or a control", () => {
    expect(found.filter((x) => !EXEMPT.has(x.key)).map((x) => x.said)).toEqual([]);
  });

  it("every exemption is still needed", () => {
    const keys = new Set(found.map((x) => x.key));
    expect([...EXEMPT.keys()].filter((k) => !keys.has(k))).toEqual([]);
  });

  it("the stylesheet has no link made tall enough to pass for a button", () => {
    expect(readFileSync("src/app/booster.css", "utf8")).not.toMatch(/\.link-line|\.back-to-settings/);
  });

  it("would catch one", () => {
    const words = (jsx: string) => bareLinks(`export const x = ${jsx};`).map((f) => f.words);
    // Alone on its line, whatever it says, after a finished sentence, or tall enough to press.
    expect(words(`<p><a href="/x">Messages</a></p>`)).toEqual(["Messages"]);
    expect(words(`<p>What's done so far. <Link href="/">Back to Home</Link></p>`)).toEqual(["Back to Home"]);
    expect(words(`<p>Viewing {name}. <a href="/choose-family">Switch family</a></p>`)).toEqual(["Switch family"]);
    expect(words(`<p>It is on the <a className="link-line" href="/x">Payments</a> page.</p>`)).toEqual(["Payments"]);
    expect(words(`<p><Link href="/x">{WORDS.display}</Link></p>`)).toEqual(["{WORDS.display}"]);
    // A cell's or a row's words that say what pressing does aren't a record's name.
    expect(words(`<DataTable columns={[{ key: "family", cell: (r) => <Link href={r.at}>Open the family</Link> }]} />`)).toEqual(["Open the family"]);
    expect(words(`<ListRow title={<Link href="/x">What it owes</Link>} />`)).toEqual(["What it owes"]);
    expect(words(`<DataTable columns={[{ key: "x", cell: (b) => <Link href={b.at}>Its buy-outs</Link> }]} />`)).toEqual(["Its buy-outs"]);
    // Text that only stands before it is no sentence.
    expect(words(`<p>Next: <Link href="/x">Payments</Link></p>`)).toEqual(["Payments"]);
    expect(words(`<p>For the fall season · <Link href="/x">Forms</Link></p>`)).toEqual(["Forms"]);
  });

  it("leaves words in a sentence, a record's name and a control as they are", () => {
    for (const jsx of [
      `<p>Your invoice is on the <Link href="/payments">Payments</Link> page.</p>`,
      `<p>Sort it out on {may ? <Link href="/staff/links">Accounting links</Link> : "Accounting links"}</p>`,
      `<p>The roster can't be shown. <Link href="/staff/roster">Open the roster</Link> to see why.</p>`,
      `<DataTable columns={[{ key: "name", cell: (r) => <Link href={r.at}>{r.name}</Link> }]} />`,
      `<ListRow title={<Link href={at}>{f.name}</Link>} />`,
      `<nav><a href="/">Home</a></nav>`,
      `<ol className="setup-progress"><li><a href="?step=one">{s.label}</a></li></ol>`,
      `<LinkButton href="/x">See the whole season</LinkButton>`,
    ]) expect(bareLinks(`export const x = ${jsx};`), jsx).toEqual([]);
  });
});
