import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The portal's store moves into the club's books only when staff confirm it (the owner's decision of 2026-11-30,
 * src/lib/store/books-move.ts): one chain leads to the move, from the one route the page's press is sent to, and no job, read,
 * server action or other caller is on it. A new caller is a decision named in a brief.
 */
const root = path.resolve(__dirname, "../..");
const files = (readdirSync(path.join(root, "src"), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => `src/${f.replaceAll("\\", "/")}`);
const using = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(path.join(root, f), "utf8"))).sort();

const ROUTE = "src/app/staff/(app)/store/items/move/confirm/route.ts";
/** Every file that names syncCatalog(): the job, staff's and the worker's paced reads, and Stripe's own. */
const SYNC_CALLERS = ["src/app/api/stripe/callback/route.ts", "src/app/staff/(app)/store/stripe/actions.ts", "src/lib/store/job.ts", "src/lib/store/pace.ts", "src/lib/store/sync.ts"];

/** A source that names the route anywhere but in its notes: its file in an import, however it is reached, or its address, with anything after it. */
const reachesRoute = (source: string) => /["'`](?:[^"'`\n]*\/)?move\/confirm(?=["'`?#/])|["'`]\.{1,2}\/(?:[^"'`\n]*\/)?confirm(?:\/route(?:\.ts)?)?["'`]/
  .test(source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1"));

describe("the press's route", () => {
  it.each([
    'import { POST } from "./items/move/confirm/route";', 'import { POST } from "./confirm/route";', 'const r = await import("../move/confirm/route");',
    'export { POST } from "@/app/staff/(app)/store/items/move/confirm/route";', 'import * as r from "../confirm/route.ts";',
    'await fetch("/staff/store/items/move/confirm?x=1");', "await fetch('/staff/store/items/move/confirm#x');", 'await fetch(`/staff/store/items/move/confirm`);', 'await fetch("/staff/store/items/move/confirm/");',
    'await fetch(`${base}/staff/store/items/move/confirm?x`);',
  ])("is found where it is reached: %s", (source) => { expect(reachesRoute(source)).toBe(true); });

  it.each(["// see /staff/store/items/move/confirm", "/* items/move/confirm/route.ts */", " * (src/app/staff/(app)/store/items/move/confirm/route.ts)".replace(/^/, "/**\n") + "\n */",
    'import { MoveConfirm } from "./move-confirm";', 'const a = "/staff/store/items/move";'])("isn't found where it is only told of, or something else is named: %s", (source) => { expect(reachesRoute(source)).toBe(false); });
});

describe("the store's move into the books", () => {
  it("has one caller at each step: the press's route, staff's read, and that read's save", () => {
    expect(using(/\bmoveStoreAction\b/)).toEqual([]); // the server action it once was: Next.js could send it late
    expect(using(/\bmoveStoreNow\b/)).toEqual([ROUTE, "src/lib/store/pace.ts", "src/lib/store/sync.ts"]); // sync.ts's note
    // Only the page's press is sent there, once, and not by a server action.
    expect(using(/\bMOVE_CONFIRM\b/)).toEqual(["src/app/staff/(app)/store/items/move-words.ts", "src/app/staff/(app)/store/items/move/move-confirm.tsx"]);
    expect(files.filter((f) => reachesRoute(readFileSync(path.join(root, f), "utf8")))).toEqual(["src/app/staff/(app)/store/items/move-words.ts"]); // its address, once
    const page = readFileSync(path.join(root, "src/app/staff/(app)/store/items/move/move-confirm.tsx"), "utf8");
    expect(page.match(/\bfetch\(/g)).toHaveLength(1);
    expect(page).not.toMatch(/keepalive|sendBeacon|from "\.\.\/\.\.\/actions"/);
    const route = readFileSync(path.join(root, ROUTE), "utf8");
    expect(route).not.toMatch(/["']use server["']|access-control|NextResponse\.redirect/);
    expect(route).toMatch(/const press = staffAction\(ITEMS, /); // the guard every staff action has, not a copy of it
    expect(using(/\bmoveIntoBooks\b/)).toEqual(["src/lib/store/books-move.ts", "src/lib/store/sync.ts"]);
    // The copy's own callers, under whatever name: a new one is read for a press it might give. None but these may import it.
    expect(using(/\bsyncCatalog\b/)).toEqual(SYNC_CALLERS);
    for (const f of SYNC_CALLERS.filter((x) => !["src/lib/store/pace.ts", "src/lib/store/sync.ts"].includes(x))) {
      expect(readFileSync(path.join(root, f), "utf8"), f).not.toMatch(/\bpress\s*[:,}]/);
    }
    expect(using(/\bMovePress\b/)).toEqual(["src/lib/store/books-move.ts", "src/lib/store/pace.ts", "src/lib/store/sync.ts"]);
  });

  it("is reached in the save only past the line that ends a read with no press", () => {
    const sync = readFileSync(path.join(root, "src/lib/store/sync.ts"), "utf8");
    const ends = sync.indexOf("if (review && !o.press) return");
    expect(ends).toBeGreaterThan(0);
    expect(sync.indexOf("await moveIntoBooks(")).toBeGreaterThan(ends);
    expect(sync).toMatch(/if \(o\.press\) \{\s+const refused = await moveIntoBooks\(/);
    expect(readFileSync(path.join(root, "src/lib/store/job.ts"), "utf8")).not.toMatch(/\bpress\b|moveStoreNow|moveIntoBooks/);
  });
});
