import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The portal's store moves into the club's books only when staff confirm it (the owner's decision of 2026-11-30,
 * src/lib/store/books-move.ts): one chain leads to the move, from the one staff action, and no job, read or other
 * caller is on it. A new caller is a decision named in a brief.
 */
const root = path.resolve(__dirname, "../..");
const files = (readdirSync(path.join(root, "src"), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => `src/${f.replaceAll("\\", "/")}`);
const using = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(path.join(root, f), "utf8"))).sort();

/** Every file that names syncCatalog(): the job, staff's and the worker's paced reads, and Stripe's own. */
const SYNC_CALLERS = ["src/app/api/stripe/callback/route.ts", "src/app/staff/(app)/store/stripe/actions.ts", "src/lib/store/job.ts", "src/lib/store/pace.ts", "src/lib/store/sync.ts"];

describe("the store's move into the books", () => {
  it("has one caller at each step: the staff action, staff's read, and that read's save", () => {
    expect(using(/\bmoveStoreAction\b/)).toEqual(["src/app/staff/(app)/store/actions.ts", "src/app/staff/(app)/store/items/move-drawer.tsx", "src/lib/store/books-move.ts", "src/lib/store/pace.ts"]); // the last two name it in their notes
    expect(using(/\bmoveStoreNow\b/)).toEqual(["src/app/staff/(app)/store/actions.ts", "src/lib/store/pace.ts", "src/lib/store/sync.ts"]); // sync.ts's note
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
