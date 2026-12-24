import { describe, it, expect, beforeEach, vi } from "vitest";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, messageScheduled, messageVersion, role, roleAssignment, roleRule } from "@/lib/db/schema";
import { deleteMessageAction, editMessageAction, postMessageAction } from "@/app/staff/(app)/messages/actions";
import StaffMessagesPage from "@/app/staff/(app)/messages/page";
import MessagesPage from "@/app/(parent)/messages/page";
import { myMessages } from "@/lib/messages/parent";
import { postScheduled } from "@/lib/messages/scheduled";
import { searchText, typedSearch } from "@/lib/messages/search";
import { listMessages } from "@/lib/messages/staff";
import { resetDb, seedStaff } from "../helpers/db";
import { seedMessage, seedScheduled } from "../helpers/messages";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";

/**
 * Find a message (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 6, issue #280): the words of a
 * message's current version, over the reader's own list alone. What is typed is kept nowhere.
 */
vi.setConfig({ testTimeout: 30_000 });
type Staff = { id: string; name: string; email: string };
const doc = (...words: string[]) => ({ type: "doc", content: words.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) });
const at = (minute: number) => new Date(Date.UTC(2026, 9, 1, 15, minute));

let coach: Staff, admin: Staff, a: SeededParent, b: SeededParent;
const found = async (typed: unknown, who = a) => (await myMessages(who.identity.parentId, typedSearch(typed as string))).map((m) => m.title);
const staffFound = async (typed: unknown, oneFamily: boolean) => (await listMessages(oneFamily, typedSearch(typed as string))).map((m) => m.title);
beforeEach(async () => {
  await resetDb();
  coach = await seedStaff({ email: "coach@club.org", name: "Casey Coach" });
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  const [r] = await db.insert(role).values({ key: "poster", name: "Poster" }).returning();
  await db.insert(roleRule).values({ roleId: r!.id, kind: "include", pattern: "Messages.Post.ReadWrite" });
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: coach.id });
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
});

describe("what a search finds", () => {
  it("every word typed, in any order, part of a word, whatever its case and accents, in the title or the text", async () => {
    await seedMessage({ postedBy: coach.id, titles: ["Café night at the Señor's"], text: "Bring the big DRUMS", postedAt: at(1) });
    await seedMessage({ postedBy: coach.id, titles: ["Camp forms"], text: "Drumline packs on Monday", postedAt: at(2) });
    expect(await found("cafe")).toEqual(["Café night at the Señor's"]);
    expect(await found("CAFÉ  senor")).toEqual(["Café night at the Señor's"]);
    expect(await found("drum")).toEqual(["Camp forms", "Café night at the Señor's"]);
    expect(await found("monday camp")).toEqual(["Camp forms"]);
    expect(await found("camp senor")).toEqual([]);
    expect(await found("")).toHaveLength(2);
    expect(await found("   ")).toHaveLength(2);
  });

  it("% and _ and \\ as themselves", async () => {
    await seedMessage({ postedBy: coach.id, titles: ["100% attendance"], postedAt: at(1) });
    await seedMessage({ postedBy: coach.id, titles: ["file_name and C:\\band"], postedAt: at(2) });
    await seedMessage({ postedBy: coach.id, titles: ["Plain words"], postedAt: at(3) });
    expect(await found("%")).toEqual(["100% attendance"]);
    expect(await found("_")).toEqual(["file_name and C:\\band"]);
    expect(await found("\\")).toEqual(["file_name and C:\\band"]);
    expect(await found("'; drop table message; --")).toEqual([]);
  });

  it("the current version alone, and nothing of a deleted message", async () => {
    const edited = await seedMessage({ postedBy: coach.id, titles: ["Rain plan", "Sun plan"], postedAt: at(1) });
    expect(await found("rain")).toEqual([]);
    expect(await found("sun")).toEqual(["Sun plan"]);
    asStaff(admin);
    expect(await deleteMessageAction(edited)).toMatchObject({ ok: true });
    expect(await found("sun")).toEqual([]);
    expect(await staffFound("sun", true)).toEqual([]);
  });

  it("nothing a reader may not see: another family's words find what an unknown word finds, and staff need the permission", async () => {
    await seedMessage({ postedBy: admin.id, titles: ["Wrenhallow deposit"], family: b.identity.familyId });
    expect(await found("wrenhallow", b)).toEqual(["Wrenhallow deposit"]);
    asParent(a.identity);
    const theirs = await renderPage(MessagesPage, { searchParams: { q: "wrenhallow" } });
    const nothing = await renderPage(MessagesPage, { searchParams: { q: "zzzzzzzzzz" } });
    expect(theirs.replaceAll("wrenhallow", "zzzzzzzzzz")).toBe(nothing);
    expect(await staffFound("wrenhallow", true)).toEqual(["Wrenhallow deposit"]);
    asStaff(coach);
    const staff = await renderPage(StaffMessagesPage, { searchParams: { q: "wrenhallow" } });
    expect(staff).toContain("No messages with &quot;wrenhallow&quot;.");
    expect(staff).not.toContain("Wrenhallow deposit");
  });

  it("the pinned one first, among those found", async () => {
    await seedMessage({ postedBy: coach.id, titles: ["Camp one"], postedAt: at(1), pinned: true });
    await seedMessage({ postedBy: coach.id, titles: ["Camp two"], postedAt: at(2) });
    await seedMessage({ postedBy: coach.id, titles: ["Tickets"], postedAt: at(3) });
    expect(await found("camp")).toEqual(["Camp one", "Camp two"]);
    expect(await found("tickets")).toEqual(["Tickets"]);
  });
});

describe("the text a save keeps", () => {
  it("is written by a post, an edit and a scheduled message as it posts, from what each says", async () => {
    asStaff(coach);
    const r = await postMessageAction({ audience: "everyone", groupIds: [], title: "Première", body: doc("Bring a chair."), files: [], email: false });
    if (!r.ok) throw new Error(r.errors.join(" "));
    expect(await editMessageAction(r.id, { title: "Première", body: doc("Bring a stool."), files: [], email: false })).toMatchObject({ ok: true });
    const kept = async () => (await db.select({ n: messageVersion.n, text: messageVersion.searchText }).from(messageVersion).orderBy(messageVersion.savedAt)).map((v) => v.text);
    expect(await kept()).toEqual(["premiere bring a chair.", "premiere bring a stool."]);
    const s = await seedScheduled({ writtenBy: coach.id, title: "Late bus", text: "Leaves at NINE" });
    expect(await found("nine")).toEqual([]);
    expect(await staffFound("nine", true)).toEqual([]);
    await db.update(messageScheduled).set({ postAt: new Date(Date.now() - 1000) }).where(eq(messageScheduled.id, s.id));
    await postScheduled();
    expect(await found("nine")).toEqual(["Late bus"]);
  });

  it("keeps a word whole across bold, apart across blocks, and leaves out links' addresses and pictures", () => {
    const text = (t: string, marks?: unknown[]) => ({ type: "text", text: t, ...(marks ? { marks } : {}) });
    const body = { type: "doc", content: [
      { type: "heading", attrs: { level: 2 }, content: [text("Ho"), text("me", [{ type: "bold" }])] },
      { type: "paragraph", content: [text("map", [{ type: "link", attrs: { href: "https://secret.example/route" } }]), { type: "hardBreak" }, text("Gate B")] },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("one")] }] }, { type: "listItem", content: [{ type: "paragraph", content: [text("two")] }] }] },
      { type: "image", attrs: { attachment: "x", alt: "Team photo" } }] };
    expect(searchText("Game", body as never)).toBe("game home map gate b one two");
  });
});

describe("the box", () => {
  it("is there once a reader has more than ten messages they may see, a deleted one not counted", async () => {
    for (let i = 0; i < 10; i++) await seedMessage({ postedBy: coach.id, titles: [`News ${i}`], postedAt: at(i) });
    await seedMessage({ postedBy: coach.id, titles: ["Gone"], deleted: { by: admin.id } });
    await seedMessage({ postedBy: coach.id, titles: ["For B"], family: b.identity.familyId });
    const box = async () => (await renderPage(MessagesPage)).includes("Find a message"), staffBox = async () => (await renderPage(StaffMessagesPage)).includes("Find a message");
    asParent(a.identity); expect(await box()).toBe(false);
    asParent(b.identity); expect(await box()).toBe(true);
    asStaff(coach); expect(await staffBox()).toBe(false);
    asStaff(admin); expect(await staffBox()).toBe(true);
  });

  it("says there is nothing with those words, drawn as text and cut to a hundred characters, with the way back", async () => {
    await seedMessage({ postedBy: coach.id, titles: ["News"] });
    asParent(a.identity);
    const html = await renderPage(MessagesPage, { searchParams: { q: '<img src=x onerror="1">' } });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
    expect(html).toContain("Show all messages");
    expect(html).toMatch(/<input[^>]*maxLength="100"[^>]*id="messages-q"/);
    expect(html).not.toContain("No messages yet");
    expect(await renderPage(MessagesPage, { searchParams: { q: "camp" } })).toContain("No messages with &quot;camp&quot;.");
    expect(typedSearch("x".repeat(500))).toHaveLength(100);
    // Accents alone leave no word to look for: the whole list, not "found".
    expect(typedSearch("\u00b4 \u0301")).toBe("");
    for (const bad of [undefined, null, 5, {}]) expect(typedSearch(bad as never)).toBe("");
    expect(await renderPage(MessagesPage, { searchParams: { q: ["camp", "news"] } })).toContain("Messages");
  });

  it("leaves Scheduled out while staff look for something, and keeps what was typed nowhere", async () => {
    await seedMessage({ postedBy: coach.id, titles: ["News"] });
    await seedScheduled({ writtenBy: coach.id, title: "Camp later" });
    const log = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    asStaff(coach);
    expect(await renderPage(StaffMessagesPage)).toContain("Camp later");
    expect(await renderPage(StaffMessagesPage, { searchParams: { q: "camp" } })).not.toContain("Camp later");
    asParent(a.identity);
    await renderPage(MessagesPage, { searchParams: { q: "brackenword" } });
    expect(JSON.stringify(await db.select().from(auditLog))).not.toMatch(/brackenword|"camp"/);
    for (const l of log) { expect(JSON.stringify(l.mock.calls)).not.toContain("brackenword"); l.mockRestore(); }
  });
});
