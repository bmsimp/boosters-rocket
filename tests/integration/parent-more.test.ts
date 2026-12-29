import { describe, it, expect, beforeEach } from "vitest";
import { asParent, atPath, renderPage, signedOut } from "../helpers/signed-in";

import { createElement } from "react";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, messageRead, messageVersion, season, seasonStep, setting } from "@/lib/db/schema";
import FormsPage from "@/app/(parent)/forms/page";
import ParentLayout from "@/app/(parent)/layout";
import MessagePage from "@/app/(parent)/messages/[id]/page";
import MorePage from "@/app/(parent)/more/page";
import type { ParentCtx } from "@/lib/guards";
import { countMyClubFiles, myClubFiles } from "@/lib/files/club-parent";
import { loadMyForms } from "@/lib/forms/my-forms";
import { myMessages } from "@/lib/messages/parent";
import { signMyForm } from "@/lib/forms/sign-here";
import { agreeToSign } from "@/lib/forms/signing";
import { newestVersion } from "@/lib/forms/words";
import { myMore } from "@/lib/parents/more";
import { loadMyFamily } from "@/lib/parents/my-family";
import { PARTS_SETTING } from "@/lib/settings/parts";
import { resetDb, seedStaff } from "../helpers/db";
import { seedClubFile } from "../helpers/club-files";
import { groupOf, seedPortalForm } from "../helpers/forms";
import { seedMessage } from "../helpers/messages";
import { FAMILY_A, FAMILY_B, seedSignedInParent, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { seedSeason } from "../helpers/season";

/**
 * More (issue #511): the areas that aren't in the bar, with how many new messages and forms to sign wait in them. The
 * count is the session's own parent's and family's: another family's never adds to it, and it goes when they are done.
 */
const ctxOf = (p: SeededParent): ParentCtx => ({ ...p.identity, ip: null });
const facts = (p: SeededParent) => myMore(p.identity.familyId, p.identity.parentId);
const textOf = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");
const frame = async (p: SeededParent, at = "/") => { asParent(p.identity); atPath(at); return renderPage(ParentLayout, { children: createElement("main", null, "the page") }); };
const tab = (html: string) => /<nav class="tabs"[\s\S]*?(<a [^>]*href="\/more"[^>]*>[\s\S]*?<\/a>)/.exec(html)?.[1] ?? "";
const button = (html: string) => /<button [^>]*class="more-button"[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0] ?? "";
const hidden = (html: string) => /<span class="visually-hidden">(: [^<]*)<\/span>/.exec(html)?.[1] ?? null;
/** The More page's rows: each one's address, and its words. */
const rows = async (p: SeededParent) => {
  asParent(p.identity);
  return [...(await renderPage(MorePage)).matchAll(/<a class="list-link" href="([^"]*)">([\s\S]*?)<\/a>/g)].map((m) => [m[1], textOf(m[2]!).trim()]);
};

beforeEach(async () => { await resetDb(); signedOut(); });

describe("another family's", () => {
  it("messages, forms and files never count, and its own do", async () => {
    const { a, b } = await seedTwoFamilies();
    const before = { a: await facts(a), b: await facts(b) };
    const [current] = await db.select({ id: season.id }).from(season).where(eq(season.isCurrent, true));
    const staff = await seedStaff({ email: "extra@club.example", name: "Extra Poster" });
    await seedMessage({ postedBy: staff.id, titles: ["For B alone"], family: b.identity.familyId });
    await seedMessage({ postedBy: staff.id, titles: ["For B's group"], groups: [b.calendar!.groupId] });
    await seedClubFile({ name: "B's chart", addedBy: staff.id, position: 3, groups: [b.calendar!.groupId] });
    const [step] = await db.select({ id: seasonStep.id }).from(seasonStep).where(eq(seasonStep.seasonId, current!.id)).limit(1);
    await seedPortalForm({ stepId: step!.id, title: "B's own form", appliesTo: "family", required: true, chosen: [FAMILY_B.family.qboId] });
    await seedPortalForm({ stepId: step!.id, title: "B's student's form", appliesTo: "student", required: true, chosen: [FAMILY_B.students[0]!.qboId] });
    expect(await facts(a)).toEqual(before.a);
    expect(await facts(b)).toEqual({ ...before.b, newMessages: before.b.newMessages + 2, formsToSign: before.b.formsToSign + 2, files: before.b.files + 1 });
    // What A is drawn, in the frame and on the page, names nothing of B's.
    for (const html of [await frame(a), await renderPage(MorePage)]) for (const marker of b.markers) expect(html).not.toContain(marker);
  });

  it("files are counted as the Files page lists them", async () => {
    const { a, b } = await seedTwoFamilies();
    for (const p of [a, b]) expect(await countMyClubFiles(p.identity.familyId)).toBe((await myClubFiles(p.identity.familyId))!.length);
  });
});

describe("the count", () => {
  async function waiting(o: { appliesTo?: "family" | "student" } = {}) {
    const a = await seedSignedInParent(FAMILY_A);
    const s = await seedSeason({ name: "Fall", steps: [{ name: "Forms" }, { name: "Uniforms" }] });
    const requirementId = await seedPortalForm({ stepId: s.stepIds.Forms!, title: "Travel consent", appliesTo: o.appliesTo ?? "family", required: true });
    const staff = await seedStaff({ email: "coach@club.example", name: "Coach Example" });
    const messageId = await seedMessage({ postedBy: staff.id, titles: ["Practice moved"] });
    return { a, season: s, requirementId, messageId, staff };
  }

  it("says in words what it counts on the tab and on the button, and goes when the message is read and the form signed", async () => {
    const { a, requirementId, messageId } = await waiting();
    let html = await frame(a);
    for (const drawn of [tab(html), button(html)]) {
      expect(drawn).toContain(`<span class="nav-count num" aria-hidden="true">2</span>`);
      expect(hidden(drawn)).toBe(": 1 new message, 1 form to sign");
    }
    expect(await rows(a)).toEqual([["/messages", "Messages 1 new"], ["/forms", "Forms 1 to sign"], ["/season", "Season Step 1 of 2: Forms"], ["/family", "Family Your students, guardians and contact details"]]);

    const asked = async () => renderPage(MessagePage, { params: { id: messageId } });
    asParent(a.identity);
    await asked();
    expect((await facts(a)).newMessages).toBe(0);
    html = await frame(a);
    expect(hidden(tab(html))).toBe(": 1 form to sign");

    const ctx = ctxOf(a), forms = (await loadMyForms(ctx, (await loadMyFamily(ctx))!))!;
    const requestId = (await groupOf(forms.groups, FAMILY_A.family.qboId))!.forms[0]!.requestId!;
    expect((await agreeToSign(ctx, requestId, null)).ok).toBe(true);
    expect((await signMyForm(ctx, requestId, (await newestVersion(requirementId))!.id, "Ansgar Alderquist", null)).ok).toBe(true);
    expect(await facts(a)).toMatchObject({ newMessages: 0, formsToSign: 0 });
    html = await frame(a);
    expect(html).not.toContain("nav-count");
    expect(hidden(button(html))).toBeNull();
    expect((await rows(a)).slice(0, 2)).toEqual([["/messages", "Messages No new messages"], ["/forms", "Forms Forms to sign, and the ones you've signed"]]);
  });

  it("of new messages is the list's: unread ones, and a read one whose later edit was emailed, never a quiet edit or a deleted one", async () => {
    const { a, staff } = await waiting();
    const post = async (titles: string[], emailed = false) => {
      const id = await seedMessage({ postedBy: staff.id, titles });
      await db.insert(messageRead).values({ messageId: id, parentId: a.identity.parentId, versionN: 1 });
      if (emailed) await db.update(messageVersion).set({ emailed: true }).where(and(eq(messageVersion.messageId, id), eq(messageVersion.n, 2)));
    };
    await post(["Read"]);
    await post(["Read, then emailed", "Changed"], true);
    await post(["Read, then quiet", "Quietly changed"]);
    await seedMessage({ postedBy: staff.id, titles: ["Gone"], deleted: { by: staff.id } });
    expect((await facts(a)).newMessages).toBe(2);
    expect((await myMessages(a.identity.parentId)).filter((m) => m.isNew).map((m) => m.title).sort()).toEqual(["Changed", "Practice moved"]);
  });

  it("counts a form asked of each student once for each", async () => {
    const { a } = await waiting({ appliesTo: "student" });
    expect((await facts(a)).formsToSign).toBe(FAMILY_A.students.length);
  });

  it("leaves out an optional form, and every form while the club has forms coming soon, whose row says so", async () => {
    const { a, season: s } = await waiting();
    await seedPortalForm({ stepId: s.stepIds.Uniforms!, title: "Photo permission", appliesTo: "family", required: false });
    expect((await facts(a)).formsToSign).toBe(1);
    await seedPortalForm({ stepId: s.stepIds.Uniforms!, title: "Uniform agreement", appliesTo: "family", required: true });
    expect((await facts(a)).formsToSign).toBe(2);
    await db.insert(setting).values({ key: PARTS_SETTING, value: { forms: false, volunteering: true } }).onConflictDoUpdate({ target: setting.key, set: { value: { forms: false, volunteering: true } } });
    expect((await facts(a)).formsToSign).toBe(0);
    expect((await rows(a))[1]).toEqual(["/forms", "Forms Coming soon"]);
    asParent(a.identity);
    expect(textOf(await renderPage(FormsPage))).toContain("Forms are coming soon");
  });
});

describe("the entries", () => {
  it("are Messages, Forms and Family for a club with no season, file or store", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    expect((await rows(a)).map((r) => r[0])).toEqual(["/messages", "/forms", "/family"]);
  });

  it("are all six when there is something behind each, with where each stands", async () => {
    const { a } = await seedTwoFamilies();
    const list = await rows(a);
    expect(list.map((r) => r[0])).toEqual(["/messages", "/forms", "/season", "/files", "/store", "/family"]);
    expect(list[3]).toEqual(["/files", "Files 2 files"]);
    expect(list[4]![1]).toMatch(/^Store (Spirit wear, tickets and fundraisers|\d+ orders? ready to pick up)$/);
  });

  it("leave out what a family whose record isn't active can't open", async () => {
    const { a } = await seedTwoFamilies();
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect(await facts(a)).toMatchObject({ formsToSign: 0, files: 0, store: false });
  });
});

describe("the frame", () => {
  it("marks More as the page that is open on its own page and on every page it leads to, and nothing else", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    for (const at of ["/more", "/messages", "/messages/abc", "/forms", "/season", "/files", "/store", "/family", "/family/details"]) {
      const html = await frame(a, at);
      for (const drawn of [tab(html), button(html)]) expect(drawn, at).toContain(`aria-current="page"`);
      expect(html.match(/aria-current="page"/g), at).toHaveLength(2);
    }
    for (const at of ["/", "/calendar", "/payments", "/volunteer", "/display"]) {
      const html = await frame(a, at);
      for (const drawn of [tab(html), button(html)]) expect(drawn, at).not.toContain("aria-current");
    }
  });

  it("draws the menu closed, saying what it opens", async () => {
    const a = await seedSignedInParent(FAMILY_A), html = await frame(a);
    expect(button(html)).toContain(`aria-haspopup="menu"`);
    expect(button(html)).toContain(`aria-expanded="false"`);
    expect(html).not.toContain(`role="menu"`);
  });
});
