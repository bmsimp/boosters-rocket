import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { MORE, MORE_PAGES, PARENT_NAV, countShown, moreMenu, parentNav, type MoreFacts } from "@/app/components/parent-nav";
import { INSTALLED } from "@/plugins";

/** The page file a parent address is served by: "/" is src/app/(parent)/page.tsx, "/family" is src/app/(parent)/family/page.tsx. */
const pageFile = (href: string) => `src/app/(parent)${href === "/" ? "" : href}/page.tsx`;

/** Every tab a parent may see: the core's and each installed plugin's (stage 5's slice P4, the slot `parent.tabs`). */
const EVERY_TAB = parentNav(INSTALLED.flatMap((p) => p.slots["parent.tabs"] ?? []));

describe("PARENT_NAV", () => {
  // The tabs and the top nav list only pages that exist.
  it("is a real array of the core's parent pages, in tab order: no money with no books", () => {
    expect(Array.isArray(PARENT_NAV)).toBe(true);
    expect(PARENT_NAV.map((n) => n.href)).toEqual(["/", "/calendar", "/volunteer"]);
    expect(PARENT_NAV.map((n) => n.label)).toEqual(["Home", "Calendar", "Volunteer"]);
  });
  it("puts QuickBooks' Payments after Calendar while it is on", () => {
    const quickbooks = INSTALLED.find((p) => p.key === "quickbooks")!;
    const tabs = parentNav(quickbooks.slots["parent.tabs"] ?? []);
    expect(tabs.map((n) => n.href)).toEqual(["/", "/calendar", "/payments", "/volunteer"]);
    expect(tabs.map((n) => n.label)).toEqual(["Home", "Calendar", "Payments", "Volunteer"]);
  });
  it("leaves room for More: with every installed plugin on, the bar holds at most four and More", () => {
    expect(EVERY_TAB.length).toBeLessThanOrEqual(4);
  });
  it("adds a tab once, and last when the tab it follows is not there", () => {
    expect(parentNav([{ href: "/x", label: "X", after: "/nowhere" }, { href: "/x", label: "X", after: "/" }]).map((n) => n.href))
      .toEqual(["/", "/calendar", "/volunteer", "/x"]);
    expect(parentNav([{ href: "/calendar", label: "Calendar again", after: "/" }])).toEqual(PARENT_NAV);
  });
  it.each([...EVERY_TAB, MORE, ...MORE_PAGES])("$label ($href) has a page on disk, so no tab leads to the not-ready page", ({ href }) => {
    expect(href).toMatch(/^\/[a-z0-9/-]*$/);
    expect(existsSync(pageFile(href)), `${pageFile(href)} does not exist: take ${href} out of PARENT_NAV until its page is built`).toBe(true);
  });
  it.each([...EVERY_TAB, MORE])("$label ($href) has an icon for the bottom tabs", ({ href }) => {
    expect(readFileSync("src/app/components/parent-tabs.tsx", "utf8")).toContain(`"${href}": <`);
  });
  it("lives in a module that is not a client module", () => {
    expect(readFileSync("src/app/components/parent-nav.ts", "utf8")).not.toMatch(/["']use client["']/);
  });
});

describe("More (issue #511)", () => {
  const NOTHING: MoreFacts = { newMessages: 0, formsToSign: 0, season: false, files: 0, store: false };
  const hrefs = (f: Partial<MoreFacts>) => moreMenu({ ...NOTHING, ...f }).entries.map((e) => e.href);
  it("lists every other area in order, each only when there is something behind it", () => {
    expect(hrefs({ season: true, files: 2, store: true })).toEqual(["/messages", "/forms", "/season", "/files", "/store", "/family"]);
    expect(hrefs({})).toEqual(["/messages", "/forms", "/family"]);
    expect(hrefs({ season: true })).toEqual(["/messages", "/forms", "/season", "/family"]);
    expect(hrefs({ files: 1 })).toEqual(["/messages", "/forms", "/files", "/family"]);
    expect(hrefs({ store: true })).toEqual(["/messages", "/forms", "/store", "/family"]);
  });
  it("holds no area that is in the bar", () => {
    expect(MORE_PAGES.filter((p) => EVERY_TAB.some((t) => t.href === p.href))).toEqual([]);
  });
  it("counts new messages and forms to sign, and says each in words", () => {
    expect(moreMenu(NOTHING)).toMatchObject({ count: 0, words: null });
    expect(moreMenu(NOTHING).entries.some((e) => e.says)).toBe(false);
    const both = moreMenu({ ...NOTHING, newMessages: 2, formsToSign: 1 });
    expect(both).toMatchObject({ count: 3, words: "2 new messages, 1 form to sign" });
    expect(both.entries.slice(0, 2)).toEqual([{ href: "/messages", label: "Messages", says: "2 new" }, { href: "/forms", label: "Forms", says: "1 to sign" }]);
    expect(moreMenu({ ...NOTHING, newMessages: 1 }).words).toBe("1 new message");
    expect(moreMenu({ ...NOTHING, formsToSign: 4 }).words).toBe("4 forms to sign");
  });
  it("draws at most two figures", () => {
    expect([1, 99, 100].map(countShown)).toEqual(["1", "99", "99+"]);
  });
});
