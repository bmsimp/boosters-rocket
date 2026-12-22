import { describe, expect, it } from "vitest";
import { FILE_COPY, FILE_MAX, readFamiliesFile, ROWS_MAX, TEMPLATE_CSV, type FileRead } from "@/lib/families/import-file";

// The reader of a spreadsheet of families (docs/superpowers/specs/2026-12-21-spreadsheet-import-design.md, sections 3, 4 and 8).

const HEAD = "Family,Student,Guardian 1,Guardian 1 email,Guardian 2,Guardian 2 email";
const utf8 = (s: string) => new TextEncoder().encode(s);
const read = (...lines: string[]) => readFamiliesFile(utf8(lines.join("\r\n")));
function good(r: FileRead) { if (!r.ok) throw new Error(r.error); return r; }
const refused = (r: FileRead) => (r.ok ? null : r.error);
const problems = (r: FileRead) => good(r).problems.map((p) => [p.rows, p.family, p.what]);
const names = (r: FileRead) => good(r).families.map((f) => f.name);

describe("a file's families", () => {
  it("are its rows, joined by family name, with guardians from any row and each once", () => {
    const r = good(read(HEAD, "Rivera Family,Maya Rivera,Alex Rivera,Alex@Example.com ,Sam Rivera,sam@example.com", "rivera family,Leo Rivera,,,,",
      "Brooks Family,,,,,", "Rivera Family,Ana Rivera,Sam Rivera,sam@example.com,Alex Rivera,alex@example.com", ""));
    expect(r.problems).toEqual([]);
    expect(r.families).toEqual([
      { id: "2", name: "Rivera Family", rows: [2, 3, 5], students: ["Maya Rivera", "Leo Rivera", "Ana Rivera"], twice: [],
        guardians: [{ name: "Alex Rivera", email: "alex@example.com" }, { name: "Sam Rivera", email: "sam@example.com" }] },
      { id: "4", name: "Brooks Family", rows: [4], students: [], twice: [], guardians: [] }]);
    expect(r.counts).toEqual({ families: 2, students: 3, guardians: 2 });
  });

  it("are read in UTF-8, with or without its mark, and in Windows-1252", () => {
    const text = `${HEAD}\nPeña Family,Zoë Peña,,,,`;
    expect(names(readFamiliesFile(utf8(text)))).toEqual(["Peña Family"]);
    expect(names(readFamiliesFile(utf8(`\uFEFF${text}`)))).toEqual(["Peña Family"]);
    const r = good(readFamiliesFile(Uint8Array.from([...text].map((c) => c.charCodeAt(0)))));
    expect(r.families[0]).toMatchObject({ name: "Peña Family", students: ["Zoë Peña"] });
  });

  it.each([",", ";", "\t"])("are read with %j between the cells, whatever the headings' order and case, naming columns it doesn't know", (sep) => {
    const row = (...cells: string[]) => cells.join(sep);
    const r = good(read(row("GUARDIAN 1  EMAIL", "Phone", "student", "Guardian 1", "", "family"), row("kim@example.com", "555", "Theo Brooks", "Kim Brooks", "a note", "Brooks Family")));
    expect(r.ignored).toEqual(["Phone"]);
    expect(r.families).toMatchObject([{ name: "Brooks Family", students: ["Theo Brooks"], guardians: [{ name: "Kim Brooks", email: "kim@example.com" }] }]);
  });

  it("keep quoted commas and quotation marks, and number rows as a spreadsheet does past a line break and a blank row", () => {
    const r = good(read(HEAD, '"Brooks, Family","Theo ""T"" Brooks","Kim', 'Brooks",kim@example.com,,', ",,,,,", "", "Chen Family,Mei Chen,Li Chen,,,"));
    expect(r.families).toMatchObject([{ name: "Brooks, Family", students: ['Theo "T" Brooks'], guardians: [{ name: "Kim Brooks" }] }]);
    expect(r.problems).toEqual([{ rows: [5], family: "Chen Family", what: "Guardian 1 has a name but no email." }]);
  });

  it("keep a cell that starts with = as the text it is", () => {
    expect(names(read(HEAD, "=1+1,=HYPERLINK(1),,,,"))).toEqual(["=1+1"]);
  });

  it("have a student listed twice once, and say so", () => {
    expect(good(read(HEAD, "Rivera Family,Maya Rivera,,,,", "Rivera Family,maya rivera,,,,")).families[0]).toMatchObject({ students: ["Maya Rivera"], twice: ["Maya Rivera"] });
  });
});

describe("a row to fix leaves its whole family out", () => {
  it("for two households with one name, which never become one family", () => {
    const r = read(HEAD, "Smith Family,Ann Smith,Jo Smith,jo@example.com,,", "Smith Family,Bo Smith,Pat Smith,pat@example.com,,", "Chen Family,Mei Chen,,,,");
    expect(problems(r)).toEqual([[[2, 3], "Smith Family", FILE_COPY.differentGuardians]]);
    expect(names(r)).toEqual(["Chen Family"]);
    expect(good(r).leftOut).toBe(1);
    // One guardian more on one of the rows is a different list too.
    expect(names(read(HEAD, "Smith Family,Ann,Jo Smith,jo@example.com,,", "Smith Family,Bo,Jo Smith,jo@example.com,Pat Smith,pat@example.com"))).toEqual([]);
  });

  it.each([
    ["Chen Family,Mei,Li Chen,,,", FILE_COPY.noEmail("Guardian 1")],
    ["Chen Family,Mei,,,,li@example.com", FILE_COPY.noName("Guardian 2")],
    ["Chen Family,Mei,Li Chen,li@,,", FILE_COPY.badEmail("Guardian 1", "li@")],
    [`Chen Family,Mei,${"L".repeat(101)},li@example.com,,`, FILE_COPY.guardianName("Guardian 1")],
    [`Chen Family,${"M".repeat(101)},,,,`, FILE_COPY.studentName("That name is too long: 100 characters at most.")],
    ['Chen Family,"Mei\nChen",,,,', FILE_COPY.studentName("A name must be on one line, with no tabs.")],
    ["Chen Family,Mei,Li Chen,li@example.com,,,extra", FILE_COPY.extraCells],
  ])("%j", (row, what) => {
    const r = read(HEAD, "Chen Family,Bo,,,,", row, "Park Family,Joon,,,,");
    expect(problems(r)).toEqual([[[3], "Chen Family", what]]);
    expect(names(r)).toEqual(["Park Family"]);
  });

  it("for a family name the portal can't take", () => {
    const r = read(HEAD, `${"C".repeat(101)},Mei,,,,`);
    expect(problems(r)).toEqual([[[2], "C".repeat(100), FILE_COPY.familyName("That name is too long: 100 characters at most.")]]);
    expect(names(r)).toEqual([]);
  });

  it("for one address under two names, in every family that lists it", () => {
    const r = read(HEAD, "Ortiz Family,Nico,Dana Ortiz,dana@example.com,,", "Park Family,Joon,D. Park,dana@example.com,,", "Chen Family,Mei,,,,");
    expect(problems(r)).toEqual([[[2], "Ortiz Family", FILE_COPY.twoNames("dana@example.com", "Dana Ortiz", "D. Park")], [[3], "Park Family", FILE_COPY.twoNames("dana@example.com", "Dana Ortiz", "D. Park")]]);
    expect(names(r)).toEqual(["Chen Family"]);
  });

  it("never for a no-break space, which is a space: one household stays one", () => {
    const r = read(HEAD, "Smith Family,Ann Smith,,,,", "Smith\u00a0Family,Bo\u00a0Smith,,,,");
    expect(problems(r)).toEqual([]);
    expect(names(r)).toEqual(["Smith Family"]);
    expect(r.ok && r.families[0]!.students).toEqual(["Ann Smith", "Bo Smith"]);
  });

  it("for a row with no family name, with the family above it, which the row may belong to", () => {
    const r = read(HEAD, "Rivera Family,Maya,,,,", ",Leo,,,,", "Chen Family,Mei,,,,");
    expect(problems(r)).toEqual([[[3], null, FILE_COPY.noFamilyName("Rivera Family")]]);
    expect(names(r)).toEqual(["Chen Family"]);
    expect(problems(read(HEAD, ",Leo,,,,"))).toEqual([[[2], null, FILE_COPY.noFamilyName(null)]]);
  });
});

describe("a file is refused", () => {
  it("when it is a workbook, too big, empty, headings alone, no CSV, or has no Family heading", () => {
    expect(refused(readFamiliesFile(Uint8Array.from([0x50, 0x4b, 3, 4, 0])))).toBe(FILE_COPY.workbook);
    expect(refused(readFamiliesFile(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0])))).toBe(FILE_COPY.workbook);
    expect(refused(readFamiliesFile(new Uint8Array(FILE_MAX + 1)))).toBe(FILE_COPY.tooBig);
    expect(refused(read(" ", ""))).toBe(FILE_COPY.empty);
    expect(refused(readFamiliesFile(utf8(TEMPLATE_CSV)))).toBe(FILE_COPY.noRows);
    expect(refused(readFamiliesFile(utf8("Family\0Student")))).toBe(FILE_COPY.notCsv);
    expect(refused(read("Name,Student", "Rivera,Maya"))).toBe(FILE_COPY.noFamily);
    expect(refused(read("Family,family", "Rivera,Chen"))).toBe(FILE_COPY.twoColumns("Family"));
    expect(refused(read(HEAD, 'Rivera Family,"Maya'))).toBe(FILE_COPY.openQuote(2));
  });

  it("past 500 rows, blank ones not counted", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `Family ${i},,,,,`);
    expect(names(read(HEAD, ...rows(ROWS_MAX), ",,,,,"))).toHaveLength(ROWS_MAX);
    expect(refused(read(HEAD, ...rows(ROWS_MAX + 1)))).toBe(FILE_COPY.tooMany(ROWS_MAX + 1));
  });
});
