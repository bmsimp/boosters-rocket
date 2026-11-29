import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { PARENT_NAV, STORE_TAB, parentNav, phoneTabs, withStore } from "@/app/components/parent-nav";
import { INSTALLED } from "@/plugins";

/** The page file a parent address is served by: "/" is src/app/(parent)/page.tsx, "/family" is src/app/(parent)/family/page.tsx. */
const pageFile = (href: string) => `src/app/(parent)${href === "/" ? "" : href}/page.tsx`;

/** Every tab a parent may see: the core's and each installed plugin's (stage 5's slice P4, the slot `parent.tabs`). */
const EVERY_TAB = parentNav(INSTALLED.flatMap((p) => p.slots["parent.tabs"] ?? []));

describe("PARENT_NAV", () => {
  // The tabs and the top nav list only pages that exist.
  it("is a real array of the core's parent pages, in tab order: no money with no books", () => {
    expect(Array.isArray(PARENT_NAV)).toBe(true);
    expect(PARENT_NAV.map((n) => n.href)).toEqual(["/", "/calendar", "/forms", "/volunteer", "/family"]);
    expect(PARENT_NAV.map((n) => n.label)).toEqual(["Home", "Calendar", "Forms", "Volunteer", "Family"]);
  });
  it("leaves Family off the phone's bar, where it is on the initials' page, so the bar holds five with Payments on", () => {
    expect(PARENT_NAV.filter((n) => n.wide).map((n) => n.href)).toEqual(["/family"]);
    expect(phoneTabs(PARENT_NAV).map((n) => n.href)).toEqual(["/", "/calendar", "/forms", "/volunteer"]);
    expect(phoneTabs(EVERY_TAB).map((n) => n.label)).toEqual(["Home", "Calendar", "Forms", "Payments", "Volunteer"]);
    expect(readFileSync("src/app/(parent)/display/page.tsx", "utf8")).toContain('href="/family"');
  });
  it("puts QuickBooks' Payments after Forms while it is on", () => {
    const quickbooks = INSTALLED.find((p) => p.key === "quickbooks")!;
    const tabs = parentNav(quickbooks.slots["parent.tabs"] ?? []);
    expect(tabs.map((n) => n.href)).toEqual(["/", "/calendar", "/forms", "/payments", "/volunteer", "/family"]);
    expect(tabs.map((n) => n.label)).toEqual(["Home", "Calendar", "Forms", "Payments", "Volunteer", "Family"]);
  });
  it("adds a tab once, and last when the tab it follows is not there", () => {
    expect(parentNav([{ href: "/x", label: "X", after: "/nowhere" }, { href: "/x", label: "X", after: "/" }]).map((n) => n.href))
      .toEqual(["/", "/calendar", "/forms", "/volunteer", "/family", "/x"]);
    expect(parentNav([{ href: "/forms", label: "Forms again", after: "/" }])).toEqual(PARENT_NAV);
  });
  it.each(EVERY_TAB)("$label ($href) has a page on disk, so no tab leads to the not-ready page", ({ href }) => {
    expect(href).toMatch(/^\/[a-z0-9/-]*$/);
    expect(existsSync(pageFile(href)), `${pageFile(href)} does not exist: take ${href} out of PARENT_NAV until its page is built`).toBe(true);
  });
  it.each(phoneTabs(EVERY_TAB))("$label ($href) has an icon for the bottom tabs", ({ href }) => {
    expect(readFileSync("src/app/components/parent-tabs.tsx", "utf8")).toContain(`"${href}": <`);
  });
  it("adds the store's link before Family while the club has a store: a top link only, never a phone tab (the store spec, the owner's answer 3)", () => {
    expect(withStore(PARENT_NAV, false)).toEqual(PARENT_NAV);
    const tabs = withStore(PARENT_NAV, true);
    expect(tabs.map((n) => n.href)).toEqual(["/", "/calendar", "/forms", "/volunteer", "/store", "/family"]);
    expect(phoneTabs(tabs)).toEqual(phoneTabs(PARENT_NAV));
    expect(STORE_TAB.wide).toBe(true);
    expect(existsSync(pageFile(STORE_TAB.href))).toBe(true);
    expect(withStore(tabs, true)).toEqual(tabs);
  });
  it("lives in a module that is not a client module", () => {
    expect(readFileSync("src/app/components/parent-nav.ts", "utf8")).not.toMatch(/["']use client["']/);
  });
});
