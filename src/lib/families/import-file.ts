// Add families from a spreadsheet, for a club with no books (docs/superpowers/specs/2026-12-21-spreadsheet-import-design.md,
// sections 3 and 4): the template's columns, and the reader of a filled-in file. Pure: no database, no clock. Everything
// in a file is untrusted text: it is checked here, on the server, and shown as text only. Staff-only
// (tests/integration/page-guards.test.ts, STAFF_ONLY_IMPORTS).
import { guardianEmail, personName } from "@/lib/parents/guardian-input";
import { checkRecordName, NAME_MAX, nameKey } from "./names";

/** The largest file read: 1 MB, which with what is sent beside it stays under Next.js's own limit on a server action (1,048,576 bytes). */
export const FILE_MAX = 1_000_000;
/** The most rows read, the headings' row and blank rows aside. */
export const ROWS_MAX = 500;
/** How many families one save adds; the page sends the next group after it. */
export const GROUP_MAX = 25;

/** The template's headings, in its order. A file's are found by name, in any order and any case. */
export const HEADINGS = ["Family", "Student", "Guardian 1", "Guardian 1 email", "Guardian 2", "Guardian 2 email"] as const;
type Heading = (typeof HEADINGS)[number];

/** The template: the headings alone, so no example family is ever imported. The mark at its start tells Excel it is UTF-8. */
export const TEMPLATE_CSV = `\uFEFF${HEADINGS.join(",")}\r\n`;

export type FileGuardian = { name: string; email: string };
/** A family of the file with nothing to fix in it. `id` is its first row's number; `twice`, the students listed more than once. */
export type FileFamily = { id: string; name: string; rows: number[]; students: string[]; twice: string[]; guardians: FileGuardian[] };
/** Something to fix: the rows it is in, as the spreadsheet numbers them, the family they name (none for a row that names none) and what is wrong. */
export type RowProblem = { rows: number[]; family: string | null; what: string };
export type FileRead =
  | { ok: true; families: FileFamily[]; problems: RowProblem[]; leftOut: number; ignored: string[]; counts: { families: number; students: number; guardians: number } }
  | { ok: false; error: string };

export const FILE_COPY = {
  tooBig: "That file is too big. A file can be 1 MB at most.",
  empty: "That file is empty. Fill in the template and choose it again.",
  workbook: "That's an Excel workbook. In Excel, choose Save As, then CSV, and choose the new file.",
  notCsv: "That file isn't a CSV. In your spreadsheet, save it as CSV and choose the new file.",
  noFamily: "That file has no Family heading. Copy your rows into the template and choose it again.",
  noRows: "That file has headings but no rows. Add your families and choose it again.",
  twoColumns: (heading: string) => `That file has two ${heading} columns. Keep one and choose it again.`,
  tooMany: (n: number) => `That file has ${n} rows, and ${ROWS_MAX} is the most. Split it into smaller files, keeping each family's rows together.`,
  openQuote: (row: number) => `Row ${row} has a quotation mark that is never closed. Fix it and choose the file again.`,
  noFamilyName: (above: string | null) => (above === null ? "This row has no family name." : `This row has no family name, so ${above}, above it, is left out too.`),
  extraCells: "This row has more cells than there are headings.",
  familyName: (why: string) => `The family's name can't be used. ${why}`,
  studentName: (why: string) => `The student's name can't be used. ${why}`,
  noEmail: (g: string) => `${g} has a name but no email.`,
  noName: (g: string) => `${g} has an email but no name.`,
  guardianName: (g: string) => `${g}'s name is too long. A name can be 100 characters at most.`,
  badEmail: (g: string, typed: string) => `${g}'s email, “${typed}”, isn't an email address.`,
  twoNames: (email: string, a: string, b: string) => `${email} is listed as ${a} and as ${b}. One address is one person, so give it one name.`,
  differentGuardians: "These rows list different guardians. If they are two families, give each its own name. If they are one, list the same guardians on each row.",
} as const;

const starts = (b: Uint8Array, ...bytes: number[]) => bytes.every((x, i) => b[i] === x);

/** The file's text: UTF-8, or, when it isn't valid UTF-8 (Excel's plain "CSV"), Windows-1252. */
function textOf(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes); // drops a mark at its start
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

type Rec = { row: number; cells: string[] };

/**
 * The file's records, each with its row number as a spreadsheet numbers it (a blank line is a row, and a line break inside
 * quotes isn't). A cell in quotes may hold the separator, a line break, and a quotation mark written twice.
 */
function* records(text: string, sep: string): Generator<Rec | { unclosed: number }> {
  let row = 1, cells: string[] = [], cell = "", i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i]!;
    if (ch === '"' && cell === "") {
      const from = row;
      for (i++; ; i++) {
        if (i >= n) { yield { unclosed: from }; return; }
        if (text[i] !== '"') cell += text[i];
        else if (text[i + 1] === '"') { cell += '"'; i++; }
        else break;
      }
      i++;
      // Anything between the closing mark and the next separator is kept as it is.
      while (i < n && text[i] !== sep && text[i] !== "\n" && text[i] !== "\r") cell += text[i++];
    } else if (ch === sep) {
      cells.push(cell); cell = ""; i++;
      if (i === n) cells.push("");
    } else if (ch === "\n" || ch === "\r") {
      yield { row: row++, cells: [...cells, cell] };
      cells = []; cell = "";
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else { cell += ch; i++; }
  }
  if (cells.length > 0 || cell !== "") yield { row, cells: [...cells, cell] };
}

const blank = (cells: readonly string[]) => cells.every((c) => c.trim() === "");
const headingKey = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
const KNOWN = new Map<string, Heading>(HEADINGS.map((h) => [headingKey(h), h]));

/** The first row with anything in it, read with each separator: the one that finds the most of the headings is the file's. */
function separatorOf(text: string): string {
  let best = ",", most = 0;
  for (const sep of [",", ";", "\t"]) {
    for (const r of records(text, sep)) {
      if ("unclosed" in r) break;
      if (blank(r.cells)) continue;
      const found = r.cells.filter((c) => KNOWN.has(headingKey(c))).length;
      if (found > most) { most = found; best = sep; }
      break;
    }
  }
  return best;
}

/** One family as its rows are read: every row, its students, and each row's guardians where they could be read. */
type Gathering = { name: string; rows: number[]; students: Map<string, string>; twice: Map<string, string>; lists: { row: number; guardians: FileGuardian[] }[]; broken: boolean };

/** Reads a file (sections 3 and 4): its families with nothing to fix, and every row to fix. A family with any row to fix is left out whole. */
export function readFamiliesFile(bytes: Uint8Array): FileRead {
  const no = (error: string): FileRead => ({ ok: false, error });
  if (bytes.length > FILE_MAX) return no(FILE_COPY.tooBig);
  if (starts(bytes, 0x50, 0x4b, 0x03, 0x04) || starts(bytes, 0xd0, 0xcf, 0x11, 0xe0)) return no(FILE_COPY.workbook);
  const text = textOf(bytes);
  if (text.trim() === "") return no(FILE_COPY.empty);
  if (text.includes("\0")) return no(FILE_COPY.notCsv);

  const rows: Rec[] = [];
  for (const r of records(text, separatorOf(text))) {
    if ("unclosed" in r) return no(FILE_COPY.openQuote(r.unclosed));
    if (!blank(r.cells)) rows.push(r);
  }
  const head = rows.shift();
  if (!head) return no(FILE_COPY.empty);
  const at = new Map<Heading, number>();
  const ignored: string[] = [];
  for (const [i, cell] of head.cells.entries()) {
    const heading = KNOWN.get(headingKey(cell));
    if (heading === undefined) { if (cell.trim() !== "") ignored.push(cell.replace(/\s+/g, " ").trim().slice(0, NAME_MAX)); continue; }
    if (at.has(heading)) return no(FILE_COPY.twoColumns(heading));
    at.set(heading, i);
  }
  if (!at.has("Family")) return no(FILE_COPY.noFamily);
  if (rows.length === 0) return no(FILE_COPY.noRows);
  if (rows.length > ROWS_MAX) return no(FILE_COPY.tooMany(rows.length));

  const problems: RowProblem[] = [];
  const families = new Map<string, Gathering>();
  let above: Gathering | null = null;
  for (const { row, cells } of rows) {
    const get = (h: Heading) => { const i = at.get(h); return i === undefined ? "" : (cells[i] ?? "").replace(/\p{Zs}+/gu, " ").trim(); }; // a no-break space, as a web page's cells hold, is a space
    const typed = get("Family");
    if (typed === "") {
      // Often a family named on its first row only: the family above isn't added without the student this row may hold.
      if (above) above.broken = true;
      problems.push({ rows: [row], family: null, what: FILE_COPY.noFamilyName(above?.name ?? null) });
      continue;
    }
    const checked = checkRecordName(typed);
    const name = checked.ok ? checked.name : typed.replace(/\s+/g, " ").slice(0, NAME_MAX);
    const key = nameKey(checked.ok ? checked.name : typed);
    const f: Gathering = families.get(key) ?? { name, rows: [], students: new Map(), twice: new Map(), lists: [], broken: false };
    families.set(key, f);
    f.rows.push(row);
    above = f;
    const fix = (what: string) => { f.broken = true; problems.push({ rows: [row], family: f.name, what }); };
    if (!checked.ok) fix(FILE_COPY.familyName(checked.error));
    if (cells.slice(head.cells.length).some((c) => c.trim() !== "")) fix(FILE_COPY.extraCells);

    const student = get("Student");
    if (student !== "") {
      const s = checkRecordName(student);
      if (!s.ok) fix(FILE_COPY.studentName(s.error));
      else if (f.students.has(nameKey(s.name))) f.twice.set(nameKey(s.name), f.students.get(nameKey(s.name))!);
      else f.students.set(nameKey(s.name), s.name);
    }

    const guardians: FileGuardian[] = [];
    let readable = true;
    const wrong = (what: string) => { readable = false; fix(what); };
    for (const g of ["Guardian 1", "Guardian 2"] as const) {
      const rawName = get(g), rawEmail = get(`${g} email`);
      if (rawName === "" && rawEmail === "") continue;
      if (rawEmail === "") { wrong(FILE_COPY.noEmail(g)); continue; }
      if (rawName === "") { wrong(FILE_COPY.noName(g)); continue; }
      const gName = personName(rawName), email = guardianEmail(rawEmail);
      if (gName === null) wrong(FILE_COPY.guardianName(g));
      if (email === null) wrong(FILE_COPY.badEmail(g, rawEmail.replace(/\s+/g, " ").slice(0, 80)));
      if (gName !== null && email !== null) guardians.push({ name: gName, email });
    }
    if (guardians.length > 0) f.lists.push({ row, guardians: readable ? guardians : [] });
  }

  // One address is one person: an address under two names is to fix in every family that lists it.
  const names = new Map<string, string[]>();
  for (const f of families.values()) for (const l of f.lists) for (const g of l.guardians) {
    const seen = names.get(g.email) ?? [];
    if (!seen.some((n) => nameKey(n) === nameKey(g.name))) seen.push(g.name);
    names.set(g.email, seen);
  }
  for (const f of families.values()) {
    for (const [email, called] of names) {
      const where = f.lists.filter((l) => l.guardians.some((g) => g.email === email)).map((l) => l.row);
      if (called.length < 2 || where.length === 0) continue;
      f.broken = true;
      problems.push({ rows: where, family: f.name, what: FILE_COPY.twoNames(email, called[0]!, called[1]!) });
    }
    // Two households with one name must never become one family.
    const lists = f.lists.filter((l) => l.guardians.length > 0);
    const addresses = (l: (typeof lists)[number]) => [...new Set(l.guardians.map((g) => g.email))].sort().join(" ");
    if (new Set(lists.map(addresses)).size > 1) {
      f.broken = true;
      problems.push({ rows: lists.map((l) => l.row), family: f.name, what: FILE_COPY.differentGuardians });
    }
  }

  const all = [...families.values()];
  const guardiansOf = (f: Gathering) => [...new Map(f.lists.flatMap((l) => l.guardians).map((g) => [g.email, g])).values()];
  return {
    ok: true, ignored,
    problems: problems.sort((a, b) => a.rows[0]! - b.rows[0]!),
    leftOut: all.filter((f) => f.broken).length,
    families: all.filter((f) => !f.broken).map((f) => ({ id: String(f.rows[0]), name: f.name, rows: f.rows, students: [...f.students.values()], twice: [...f.twice.values()], guardians: guardiansOf(f) })),
    counts: { families: all.length, students: all.reduce((n, f) => n + f.students.size, 0), guardians: all.reduce((n, f) => n + guardiansOf(f).length, 0) },
  };
}
