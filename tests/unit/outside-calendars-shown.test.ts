import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Who may read the outside calendars for families (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, sections
// 2 and 8): the parent's Calendar and an outside event's page alone, never Home, the private link or myCalendar(). And
// the plugin's reader for them reaches nothing that can ask the outside, or opens a calendar's address.

const files = readdirSync("src", { recursive: true }).map((f) => `src/${String(f).replaceAll("\\", "/")}`).filter((f) => /\.(ts|tsx|mts)$/.test(f));
const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
/** The files of src/ a file names in an import of any kind. */
function importsOf(file: string): string[] {
  return [...code(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]!).flatMap((m) => {
    const base = m.startsWith("@/") ? `src/${m.slice(2)}` : m.startsWith(".") ? path.posix.join(path.posix.dirname(file), m) : null;
    return base === null ? [] : [[base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => /\.\w+$/.test(f) && existsSync(f)) ?? base];
  });
}
const importers = (of: string) => files.filter((f) => importsOf(f).includes(of)).sort();

describe("who reads the outside calendars for families", () => {
  it("is the Calendar page and an outside event's page alone", () => {
    expect(importers("src/lib/calendar/outside.ts")).toEqual(["src/app/(parent)/calendar/outside/[key]/page.tsx", "src/app/(parent)/calendar/page.tsx"]);
  });

  it("goes through the slot, asked in one place", () => {
    expect(files.filter((f) => code(f).includes('"calendar.sources"')).sort()).toEqual(["src/plugins/index.ts", "src/plugins/outside-calendars/plugin.ts", "src/plugins/types.ts"]);
    expect(files.filter((f) => /\bcalendarSources\b/.test(code(f))).sort()).toEqual(["src/lib/calendar/outside.ts", "src/plugins/index.ts"]);
    expect(importers("src/plugins/outside-calendars/shown.ts")).toEqual(["src/plugins/outside-calendars/plugin.ts"]);
  });

  it("reads the stored copy alone: nothing that asks the outside, and never the sealed address", () => {
    const reader = "src/plugins/outside-calendars/shown.ts";
    expect(importsOf(reader).sort()).toEqual(["src/lib/db/client.ts", "src/lib/db/schema.ts", "src/lib/volunteer/clock.ts", "src/plugins/types.ts"]);
    expect(code(reader)).not.toMatch(/address|secretBox|familyId|parentId|session/i);
  });
});
