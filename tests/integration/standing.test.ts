import { describe, it, expect, vi, beforeEach } from "vitest";

const who = vi.hoisted(() => ({ staff: null as null | { door: "staff"; staffUserId: string; name: string; email: string } }));
vi.mock("@/lib/auth/identity", () => ({
  getStaffIdentity: async () => who.staff, hasStaffSession: async () => Boolean(who.staff),
  getParentIdentity: async () => null, getParentState: async () => ({ status: "none" }), hasParentSession: async () => false,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "cf-connecting-ip": "203.0.113.42" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
  notFound: () => { throw Object.assign(new Error("NEXT_NOT_FOUND"), { notFound: true }); },
  usePathname: () => "/staff/roster", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, guardian, jobRun, parent } from "@/lib/db/schema";
import RosterPage from "@/app/staff/(app)/roster/page";
import ParentsPage from "@/app/staff/(app)/parents/page";
import { ROSTER_JOB, setRosterSource } from "@/plugins/quickbooks/books/source";
import { recordOfCustomer, syncAppRecords } from "../helpers/app-records";
import { accountingOff, resetDb, seedGuardian, seedParent, seedStaff } from "../helpers/db";
import { fam, par, seedCache, seedParentSettings, seedShape, SIGNINS_ON, stu } from "../helpers/roster-cache";
import { rowNamed } from "../helpers/table";

// Roster and Parents open on who is active, with the inactive ones a press away (issue #513): the same with QuickBooks
// on, where the family's own record in the portal decides, and with no books.

type Search = Record<string, string>;
const roster = async (search: Search = {}) => renderToStaticMarkup(await RosterPage({ searchParams: Promise.resolve(search) }));
const parents = async (search: Search = {}) => renderToStaticMarkup(await ParentsPage({ searchParams: Promise.resolve(search) }));
const CURRENT = (html: string) => /<a class="connected-option"[^>]*aria-current="page"[^>]*><span>([^<]*)/.exec(html)?.[1];

for (const books of ["QuickBooks on", "no books"] as const) {
  describe(`Active, Inactive and All, with ${books}`, () => {
    let blocked: string;
    beforeEach(async () => {
      await resetDb(); await seedShape(); await seedParentSettings(SIGNINS_ON);
      await seedCache([fam("10", "Rivera Family"), par("11", "Ana Rivera", "10", "ana@example.com"), fam("20", "Chen Family"), par("21", "Bao Chen", "20", "bao@example.com"), par("22", "Ana Rivera", "20", "ana@example.com"),
        // A student each, so neither is listed under Needs attention.
        stu("12", "Leo Rivera", "10"), stu("23", "Mei Chen", "20")]);
      await db.transaction((tx) => setRosterSource(tx, "9130000000000001"));
      await db.insert(jobRun).values({ job: ROSTER_JOB, startedBy: "worker", finishedAt: new Date(), outcome: "ok" });
      const ana = await seedParent({ name: "Ana Rivera", email: "ana@example.com" }), bao = await seedParent({ name: "Bao Chen", email: "bao@example.com" }), cam = await seedParent({ name: "Cam Rivera", email: "cam@example.com" });
      await seedGuardian({ parentId: ana.id, familyQboId: "10", sourceQboId: "11", status: "active" });
      await seedGuardian({ parentId: ana.id, familyQboId: "20", sourceQboId: "22", status: "active" });
      await seedGuardian({ parentId: bao.id, familyQboId: "20", sourceQboId: "21", status: "active" });
      await seedGuardian({ parentId: cam.id, familyQboId: "10", sourceQboId: null, status: "active" });
      await syncAppRecords();
      // The Chens left; Cam is blocked, with an open family.
      const chens = (await recordOfCustomer("20", "family"))!;
      await db.update(family).set({ active: false }).where(eq(family.id, chens));
      await db.update(guardian).set({ status: "disabled", disabledReason: "family_inactive", statusBeforeDisable: "active" }).where(eq(guardian.familyId, chens));
      await db.update(parent).set({ blocked: true, blockedAt: new Date() }).where(eq(parent.id, cam.id));
      blocked = cam.name;
      if (books === "no books") await accountingOff();
      const s = await seedStaff({ email: "ada@club.org", name: "Ada Admin", admin: true });
      who.staff = { door: "staff", staffUserId: s.id, name: s.name, email: s.email };
    });

    it("Roster opens on the active families, and shows the others by address", async () => {
      const html = await roster();
      expect(CURRENT(html)).toBe("Active");
      expect(rowNamed(html, "Rivera Family")).toBeTruthy();
      expect(html).not.toContain("Chen Family");
      expect(html).toContain("1 active family");
      expect(html).toContain("Download this list");
      const gone = await roster({ show: "inactive" });
      expect(CURRENT(gone)).toBe("Inactive");
      expect(gone).toContain("Chen Family");
      expect(gone).not.toContain("Rivera Family");
      expect(gone).not.toContain("Download this list");
      const all = await roster({ show: "all" });
      expect(all).toContain("Chen Family");
      expect(all).toContain("Rivera Family");
      // Anything else is the list as it opens.
      expect(CURRENT(await roster({ show: "everyone" }))).toBe("Active");
    });

    it("a search that matches only an inactive family says so, with the way to it", async () => {
      const html = await roster({ q: "chen" });
      expect(html).toContain("1 inactive family matches &quot;chen&quot;.");
      expect(html).toContain('href="/staff/roster?show=inactive&amp;q=chen"');
      expect(await roster({ q: "chen", show: "inactive" })).toContain("Chen Family");
    });

    it("Parents opens on whoever has a family open to them: one with another that is closed, and one blocked, among them", async () => {
      const html = await parents();
      expect(CURRENT(html)).toBe("Active");
      expect(rowNamed(html, "Ana Rivera")).toBeTruthy();
      expect(rowNamed(html, blocked)!.join(" ")).toContain("Blocked");
      expect(html).not.toContain("Bao Chen");
      expect(html).toContain("2 active");
      const gone = await parents({ show: "inactive" });
      expect(rowNamed(gone, "Bao Chen")).toBeTruthy();
      expect(gone).not.toContain("Ana Rivera");
      expect(await parents({ show: "all" })).toContain("Bao Chen");
      const found = await parents({ q: "bao" });
      expect(found).toMatch(/1 inactive \w+ matches &quot;bao&quot;\./);
      expect(found).toContain('href="/staff/parents?show=inactive&amp;q=bao"');
    });
  });
}
