import { describe, it, expect, beforeEach } from "vitest";
import { and, asc, eq, like } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, lentItem, lentLoan, lentPiece, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { lendingHeld } from "@/lib/lent/items";
import { clubToday } from "@/lib/settings/club";
import { partsInUse, setPartInUse } from "@/lib/settings/parts";
import { addItemAction, addPiecesAction, changeItemAction, changePieceAction, movePieceAction, removeItemAction, removePieceAction, retireItemAction } from "@/app/staff/(app)/lent/actions";
import { setPartInUseAction } from "@/app/staff/(app)/settings/parts/actions";
import { saveRoleChecklistAction } from "@/app/staff/(app)/settings/roles/actions";
import StaffLayout from "@/app/staff/(app)/layout";
import SeasonHub from "@/app/staff/(app)/season/page";
import RolesPage from "@/app/staff/(app)/settings/roles/page";
import PartsSettingsPage from "@/app/staff/(app)/settings/parts/page";
import LentItemsPage from "@/app/staff/(app)/lent/page";
import LentItemPage from "@/app/staff/(app)/lent/[itemId]/page";
import LentPiecePage from "@/app/staff/(app)/lent/pieces/[pieceId]/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";
import { endLoan, lending, seedLentItem, seedLoan } from "../helpers/lent";

/**
 * Lent items, slice L1 (docs/superpowers/specs/2026-12-22-lent-items-design.md): the switch, the permissions, and the
 * list of items and pieces staff keep. Handing out is slice L2: a loan here is written by hand.
 */
type Staff = { id: string; name: string; email: string };
type Answer = { ok: true; message: string } | { ok: false; errors: string[] };
const audits = () => db.select().from(auditLog).where(like(auditLog.action, "lent.%")).orderBy(asc(auditLog.id));
const actions = async () => (await audits()).map((a) => a.action);
const NOT_FROM_PAGE = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const JACKET = { name: "Marching jacket", sort: "uniform", belongsTo: "club", cost: "$185.00" };
const BLANK = { size: "", serialNumber: "", note: "" };
const SHAKO = { name: "Shako", sort: "uniform", belongsTo: "club", cost: "" };
const pieces = (from: string, to = "", size = "", serialNumber = "") => ({ from, to, size, serialNumber });
const numbersOf = async (itemId: string) => (await db.select({ n: lentPiece.number }).from(lentPiece).where(eq(lentPiece.itemId, itemId))).map((p) => p.n);
const errorsOf = (r: Answer) => (r.ok ? [] : r.errors);

async function staffWith(email: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
const itemPage = (itemId: string, show?: string) => renderPage(LentItemPage, { params: { itemId }, searchParams: show ? { show } : {} });
const piecePage = (pieceId: string) => renderPage(LentPiecePage, { params: { pieceId } });
/** The body rows of a page's first table, each as its cells' words, a tick box's cell left out. */
const rowsOf = (html: string) => [...(/<tbody[^>]*>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? "").matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
  .map((r) => [...r[1]!.replace(/<td role="cell" class="t-check">[\s\S]*?<\/td>/, "").matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => c[1]!.replace(/<span class="t-label"[^>]*>[\s\S]*?<\/span>/g, "").replace(/<[^>]+>/g, "").trim()));

let keeper: Staff;
beforeEach(async () => {
  await resetDb();
  await lending(true);
  keeper = await staffWith("keeper@club.example", "Lent.Items.ReadWrite");
  asStaff(keeper);
});

describe("lending's switch", () => {
  it("starts off, and off is not there: no menu entry, no hub row, no page, no permission on the roles checklist, and no write", async () => {
    const { itemId, pieces: p } = await seedLentItem("Shako", ["1"]);
    const admin = await seedStaff({ email: "admin@club.example", admin: true });
    asStaff(admin);
    expect(await renderPage(StaffLayout)).toContain('href="/staff/lent"');
    expect(await renderPage(SeasonHub)).toContain("The uniforms and instruments the club lends, and what is still out.");
    expect(await renderPage(RolesPage)).toContain("See what the club lends, and which students have it");
    await lending(false);
    expect(await renderPage(StaffLayout)).not.toContain('href="/staff/lent"');
    expect(await renderPage(SeasonHub)).not.toContain("/staff/lent");
    expect(await renderPage(RolesPage)).not.toContain("See what the club lends, and which students have it");
    expect(await pageOutcome(LentItemsPage)).toEqual({ notFound: true });
    expect(await pageOutcome(LentItemPage, { params: { itemId } })).toEqual({ notFound: true });
    expect(await pageOutcome(LentPiecePage, { params: { pieceId: p["1"]! } })).toEqual({ notFound: true });
    const OFF = { ok: false, errors: ["Lending is turned off, so nothing was saved. An Admin can turn it on in Settings, on the Forms, volunteering and lending page."] };
    for (const press of [() => addItemAction(JACKET), () => changeItemAction(itemId, JACKET, JACKET), () => retireItemAction(itemId), () => removeItemAction(itemId),
      () => addPiecesAction(itemId, pieces("2")), () => changePieceAction(p["1"], { size: "M", serialNumber: "", note: "" }, BLANK), () => movePieceAction(p["1"], "set_aside"), () => removePieceAction(p["1"])]) {
      expect(await press()).toEqual(OFF);
    }
    expect(await actions()).toEqual([]);
  });

  it("keeps a role's lending permission through a save made while lending is off, and gives it to no other", async () => {
    const [r] = await db.select().from(role).where(eq(role.key, "r-keeper@club.example"));
    asStaff(await seedStaff({ email: "admin@club.example", admin: true }));
    await lending(false);
    expect(await saveRoleChecklistAction(r!.id, "Uniforms", ["Roster.Read"])).toMatchObject({ ok: true });
    expect((await db.select().from(roleRule).where(eq(roleRule.roleId, r!.id))).map((x) => x.pattern).sort()).toEqual(["Lent.Items.Read", "Lent.Items.ReadWrite", "Roster.Read"]);
    expect(await saveRoleChecklistAction(null, "New", ["Lent.Items.Read"])).toMatchObject({ ok: false });
  });

  it("is turned on and off by an Admin on Settings, audited, and never while a piece is lent", async () => {
    await seedSignedInParent(FAMILY_A);
    await lending(false);
    asStaff(await staffWith("reader@club.example", "Settings.Club.ReadWrite"));
    const read = await renderPage(PartsSettingsPage);
    expect(read).toContain("An Admin can turn it on to keep a list of the uniforms and instruments the club lends.");
    expect(read).not.toContain("Turn on lending");
    await expect(setPartInUseAction("lending", true)).rejects.toBeInstanceOf(AccessDenied);
    asStaff(await seedStaff({ email: "admin@club.example", admin: true }));
    expect(await renderPage(PartsSettingsPage)).toContain("Turn on lending");
    expect(await setPartInUseAction("lending", true)).toEqual({ ok: true, message: "Lending is on. Lent items is in the menu, under Season." });
    expect(await renderPage(PartsSettingsPage)).toContain("Turn off lending");

    const { pieces: p } = await seedLentItem("Marching jacket", ["114", "115"]);
    const first = await seedLoan(p["114"]!, FAMILY_A.students[0]!.qboId, keeper.id), second = await seedLoan(p["115"]!, FAMILY_A.students[1]!.qboId, keeper.id);
    expect(await setPartInUseAction("lending", false)).toEqual({ ok: false, errors: ["2 pieces are still lent, so lending stays on until they are back."] });
    const held = await renderPage(PartsSettingsPage);
    expect(held).toContain("2 pieces are still lent, so lending stays on until they are back.");
    expect(held).not.toContain("Turn off lending");
    await endLoan(first, keeper.id);
    expect(await setPartInUseAction("lending", false)).toEqual({ ok: false, errors: ["1 piece is still lent, so lending stays on until it is back."] });
    expect((await partsInUse()).lending).toBe(true);
    await endLoan(second, keeper.id);
    expect(await setPartInUseAction("lending", false)).toEqual({ ok: true, message: "Lending is off." });
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "settings.parts.change")).orderBy(asc(auditLog.id));
    expect(rows.map((r) => [(r.before as { lending: boolean }).lending, (r.after as { lending: boolean }).lending])).toEqual([[false, true], [true, false]]);
  });

  it("waits for a write under way before it turns off, and then sees what that write lent", async () => {
    await seedSignedInParent(FAMILY_A);
    const { pieces: p } = await seedLentItem("Marching jacket", ["114"]);
    const studentId = await studentRecord(FAMILY_A.students[0]!.qboId), lentOn = await clubToday();
    let settled = false, off: ReturnType<typeof setPartInUse> | undefined;
    await db.transaction(async (tx) => {
      expect(await lendingHeld(tx)).toBe(true); // what every lending write begins with
      off = setPartInUse("lending", false, { actor: { door: "staff", id: keeper.id, label: keeper.email }, ip: null });
      void off.finally(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false);
      await tx.insert(lentLoan).values({ pieceId: p["114"]!, studentId, lentOn, lentBy: keeper.id });
    });
    expect(await off).toEqual({ ok: false, errors: ["1 piece is still lent, so lending stays on until it is back."] });
    expect((await partsInUse()).lending).toBe(true);
  });
});

describe("who may keep the list", () => {
  it("shows the list to someone who may see it, with no button, and refuses their presses, a stranger's and a parent's", async () => {
    const { itemId, pieces: p } = await seedLentItem("Trombone", ["7"], { sort: "instrument", belongsTo: "school" });
    asStaff(await staffWith("viewer@club.example", "Lent.Items.Read"));
    for (const html of [await renderPage(LentItemsPage), await itemPage(itemId), await piecePage(p["7"]!)]) {
      expect(html).toContain("Only staff who may keep the lent items can change them.");
      expect(html).not.toMatch(/Add an item|Add pieces|Change this|Retire|Remove|Set aside for repair/);
    }
    const presses = [() => addItemAction(JACKET), () => changeItemAction(itemId, JACKET, JACKET), () => retireItemAction(itemId), () => removeItemAction(itemId), () => addPiecesAction(itemId, pieces("8")),
      () => changePieceAction(p["7"], BLANK, BLANK), () => movePieceAction(p["7"], "retire"), () => removePieceAction(p["7"])];
    for (const press of presses) await expect(press()).rejects.toBeInstanceOf(AccessDenied);
    asStaff(await staffWith("other@club.example", "Roster.Read", "Season.Steps.ReadWrite"));
    expect(await pageOutcome(LentItemsPage)).toMatchObject({ redirect: "/refused" });
    asParent((await seedSignedInParent()).identity);
    for (const press of presses) await expect(press()).rejects.toBeInstanceOf(AccessDenied);
    expect(await actions()).toEqual([]);
  });
});

describe("items", () => {
  it("are added with what they are, whose they are and what one costs, audited, each mistake said in words", async () => {
    const r = await addItemAction({ ...JACKET, name: "  Marching   jacket " });
    expect(r).toMatchObject({ ok: true, message: "Marching jacket added. Add its pieces next." });
    const itemId = (r as { itemId: string }).itemId;
    expect((await audits())[0]).toMatchObject({ action: "lent.item.add", actorId: keeper.id, permission: "Lent.Items.ReadWrite", targetType: "lent_item", targetId: itemId,
      after: { name: "Marching jacket", sort: "uniform", belongsTo: "club", replacementCents: 18500, active: true } });
    expect(await addItemAction({ ...JACKET, name: "MARCHING jacket" })).toEqual({ ok: false, errors: ["There's already an item called MARCHING jacket. Choose another name."] });
    expect(await addItemAction({ name: " ", sort: "hat", belongsTo: "", cost: "lots" })).toEqual({ ok: false, errors: [
      "Give the item a name, such as Marching jacket.", "Choose what it is.", "Choose who it belongs to.",
      "Enter the cost in dollars and cents, such as 185 or 185.00, up to $100,000, or leave it empty."] });
    for (const bad of [null, "x", {}, { ...JACKET, name: 5 }, { ...JACKET, cost: undefined }, { ...JACKET, name: "x".repeat(2001) }]) expect(await addItemAction(bad)).toEqual(NOT_FROM_PAGE);
    expect(await actions()).toEqual(["lent.item.add"]);
  });

  it("make one of a name when two add it at once", async () => {
    const both = await Promise.all([addItemAction(JACKET), addItemAction({ ...JACKET, name: "marching JACKET" })]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.select().from(lentItem)).toHaveLength(1);
  });

  it("are changed, keeping their own name, with before and after; saving the same writes nothing", async () => {
    const { itemId } = await seedLentItem("Shako", []);
    expect(await changeItemAction(itemId, { name: "Shako", sort: "uniform", belongsTo: "club", cost: "" }, SHAKO)).toEqual({ ok: true, message: "Nothing was different, so nothing changed." });
    expect(await actions()).toEqual([]);
    expect(await changeItemAction(itemId, { name: "Shako", sort: "other", belongsTo: "school", cost: "40" }, SHAKO)).toEqual({ ok: true, message: "Saved." });
    expect((await audits())[0]).toMatchObject({ action: "lent.item.change", before: { sort: "uniform", belongsTo: "club", replacementCents: null }, after: { sort: "other", belongsTo: "school", replacementCents: 4000 } });
    await seedLentItem("Bib pants", []);
    expect(await changeItemAction(itemId, { name: "bib pants", sort: "other", belongsTo: "school", cost: "40" }, { ...SHAKO, sort: "other", belongsTo: "school", cost: "$40.00" })).toMatchObject({ ok: false });
    expect(await changeItemAction("nope", JACKET, JACKET)).toEqual(NOT_FROM_PAGE);
    expect(await changeItemAction(crypto.randomUUID(), JACKET, JACKET)).toEqual({ ok: false, errors: ["That item isn't on the list any more. Reload the page."] });
  });

  it("never lent can be removed with their pieces; ever lent, they can only be retired, and not while one is out", async () => {
    await seedSignedInParent(FAMILY_A);
    const wrong = await seedLentItem("Wrong thing", ["1", "2"]);
    expect(await removeItemAction(wrong.itemId)).toEqual({ ok: true, message: "Wrong thing removed." });
    expect((await audits())[0]).toMatchObject({ action: "lent.item.remove", targetId: wrong.itemId, before: { name: "Wrong thing", pieces: [{ size: null }, { size: null }] } });
    expect(await db.select().from(lentPiece)).toHaveLength(0);

    const { itemId, pieces: p } = await seedLentItem("Marching jacket", ["114"]);
    const loan = await seedLoan(p["114"]!, FAMILY_A.students[0]!.qboId, keeper.id);
    expect(await retireItemAction(itemId)).toEqual({ ok: false, errors: ["1 piece of it is still lent, so it can't be retired yet."] });
    const out = await itemPage(itemId);
    expect(out).toContain("1 piece of it is still lent, so it can&#x27;t be retired yet.");
    expect(out).not.toContain("Retire this item");
    await endLoan(loan, keeper.id);
    expect(await removeItemAction(itemId)).toEqual({ ok: false, errors: ["Marching jacket has been lent, so it can't be removed. Retire it instead."] });
    expect(await itemPage(itemId)).not.toContain("Remove this item");
    expect(await retireItemAction(itemId)).toEqual({ ok: true, message: "Marching jacket is retired." });
    // Retired: kept and listed apart, changed no more, and its name is free.
    const list = await renderPage(LentItemsPage);
    expect(list).toContain("Retired items");
    expect(await itemPage(itemId)).not.toMatch(/Add pieces|Change this item|Retire this item/);
    expect(await piecePage(p["114"]!)).toContain("Marching jacket is retired, so its pieces can&#x27;t be changed.");
    for (const r of [await addPiecesAction(itemId, pieces("9")), await changeItemAction(itemId, JACKET, JACKET), await movePieceAction(p["114"], "set_aside"), await removePieceAction(p["114"])]) expect(errorsOf(r)).toEqual(["This item is retired, so it can't be changed."]);
    expect(await addItemAction(JACKET)).toMatchObject({ ok: true });
  });
});

describe("pieces", () => {
  it("are added 80 in one press, with one audit row naming every number", async () => {
    const { itemId } = await seedLentItem("Marching jacket", []);
    expect(await addPiecesAction(itemId, pieces("101", "180", " M "))).toEqual({ ok: true, message: "80 pieces added, 101 to 180." });
    const made = await db.select().from(lentPiece).where(eq(lentPiece.itemId, itemId));
    expect(made).toHaveLength(80);
    expect(new Set(made.map((p) => p.size))).toEqual(new Set(["M"]));
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "lent.piece.add", targetType: "lent_item", targetId: itemId, after: { item: "Marching jacket", size: "M" } });
    expect((rows[0]!.after as { numbers: string[] }).numbers).toHaveLength(80);
    expect(await itemPage(itemId)).toContain("80 pieces: 80 ready to lend.");
  });

  it("are 200 at the most in one press, and one alone may have a serial number", async () => {
    const { itemId } = await seedLentItem("Trombone", []);
    expect(await addPiecesAction(itemId, pieces("1", "201"))).toEqual({ ok: false, errors: ["That's 201 pieces. Add up to 200 at a time."] });
    expect(await addPiecesAction(itemId, pieces("1", "2", "", "YSL-1"))).toEqual({ ok: false, errors: ["A serial number is for one piece. Leave it empty, or add one piece at a time."] });
    expect(await numbersOf(itemId)).toEqual([]);
    expect(await addPiecesAction(itemId, pieces("T-7", "", "", "YSL-1"))).toEqual({ ok: true, message: "Number T-7 added." });
    expect(await db.select().from(lentPiece)).toMatchObject([{ number: "T-7", serialNumber: "YSL-1", size: null }]);
    for (const bad of [null, { from: "1" }, { from: 1, to: "", size: "", serialNumber: "" }]) expect(await addPiecesAction(itemId, bad)).toEqual(NOT_FROM_PAGE);
  });

  it("never share a number within an item, case ignored, and a press with one taken adds none", async () => {
    const { itemId } = await seedLentItem("Trombone", ["t-7", "110", "112"]);
    expect(await addPiecesAction(itemId, pieces("T-7"))).toEqual({ ok: false, errors: ["Number t-7 is on the list already, so nothing was added."] });
    expect(await addPiecesAction(itemId, pieces("101", "120"))).toEqual({ ok: false, errors: ["Numbers 110 and 112 are on the list already, so nothing was added."] });
    expect(await numbersOf(itemId)).toHaveLength(3);
    // The database holds the rule by itself, and another item has numbers of its own.
    await expect(db.insert(lentPiece).values({ itemId, number: "T-7" })).rejects.toThrow();
    const other = await seedLentItem("Shako", []);
    expect(await addPiecesAction(other.itemId, pieces("110"))).toMatchObject({ ok: true });
  });

  it("never share a number when two add them at once: one press is saved whole, the other adds nothing", async () => {
    const { itemId } = await seedLentItem("Marching jacket", []);
    const both = await Promise.all([addPiecesAction(itemId, pieces("101", "180")), addPiecesAction(itemId, pieces("150", "229"))]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(errorsOf(both.find((r) => !r.ok)!)[0]).toMatch(/^Numbers 150, 151, 152, 153, 154 and 26 more are on the list already, so nothing was added\.$/);
    const numbers = await numbersOf(itemId);
    expect(numbers).toHaveLength(80);
    expect(new Set(numbers.map((n) => n.toLowerCase())).size).toBe(80);
    expect(await actions()).toEqual(["lent.piece.add"]);
  });

  it("are set aside, put back in use and retired, each press audited, and only from where it can be made", async () => {
    const { pieces: p } = await seedLentItem("Marching jacket", ["114"]);
    const id = p["114"]!;
    let html = await piecePage(id);
    expect(html).toContain("Set aside for repair");
    expect(html).not.toContain("back in use</button>");
    expect(await movePieceAction(id, "back_in_use")).toMatchObject({ ok: true }); // ready already
    expect(await actions()).toEqual([]);
    expect(await movePieceAction(id, "set_aside")).toEqual({ ok: true, message: "Number 114 is set aside." });
    html = await piecePage(id);
    expect(html).toContain("Put 114 back in use");
    expect(html).not.toMatch(/Set aside for repair|Retire this piece/);
    expect(await movePieceAction(id, "retire")).toEqual({ ok: false, errors: ["This piece has changed since the page was opened. Reload the page."] });
    expect(await movePieceAction(id, "back_in_use")).toEqual({ ok: true, message: "Number 114 is ready to lend." });
    expect(await movePieceAction(id, "retire")).toEqual({ ok: true, message: "Number 114 is retired." });
    expect(await movePieceAction(id, "back_in_use")).toMatchObject({ ok: false });
    expect((await audits()).map((a) => [a.action, (a.before as { state: string }).state, (a.after as { state: string }).state])).toEqual([
      ["lent.piece.change", "ready", "set_aside"], ["lent.piece.change", "set_aside", "ready"], ["lent.piece.change", "ready", "retired"]]);
    for (const bad of ["lost", "toString", null]) expect(await movePieceAction(id, bad)).toEqual(NOT_FROM_PAGE);
  });

  it("have a size, a serial number and a note for staff, changed with before and after", async () => {
    const { pieces: p } = await seedLentItem("Marching jacket", ["114"], { size: "M" });
    expect(await changePieceAction(p["114"], { size: "L", serialNumber: "S-9", note: " left cuff mended " }, { ...BLANK, size: "M" })).toEqual({ ok: true, message: "Saved." });
    expect((await audits())[0]).toMatchObject({ action: "lent.piece.change", targetType: "lent_piece", targetId: p["114"], before: { size: "M", staffNote: null }, after: { item: "Marching jacket", number: "114", size: "L", serialNumber: "S-9", staffNote: "left cuff mended" } });
    const html = await piecePage(p["114"]!);
    for (const words of ["Marching jacket 114", "S-9", "left cuff mended"]) expect(html).toContain(words);
    expect(await changePieceAction(p["114"], { size: "", serialNumber: "", note: "x".repeat(501) }, BLANK)).toEqual({ ok: false, errors: ["Make the note 500 characters or fewer."] });
  });

  it("keep what someone else saved since the form was opened, and refuse a change to the same field", async () => {
    const { itemId, pieces: p } = await seedLentItem("Shako", ["114"], { size: "M" });
    const opened = { ...BLANK, size: "M" };
    expect(await changePieceAction(p["114"], { ...opened, note: "left cuff mended" }, opened)).toMatchObject({ ok: true });
    expect(await changePieceAction(p["114"], { ...opened, size: "L" }, opened)).toEqual({ ok: true, message: "Saved." });
    expect(await db.select().from(lentPiece)).toMatchObject([{ size: "L", staffNote: "left cuff mended" }]);
    const SINCE = { ok: false, errors: ["Someone else changed this after you opened it, so nothing was saved. Reload the page to see it."] };
    expect(await changePieceAction(p["114"], { ...opened, size: "S" }, opened)).toEqual(SINCE);
    expect(await changeItemAction(itemId, { ...SHAKO, cost: "40" }, SHAKO)).toMatchObject({ ok: true });
    expect(await changeItemAction(itemId, { ...SHAKO, belongsTo: "school" }, SHAKO)).toMatchObject({ ok: true });
    expect(await db.select().from(lentItem)).toMatchObject([{ belongsTo: "school", replacementCents: 4000 }]);
    expect(await changeItemAction(itemId, { ...SHAKO, cost: "50" }, SHAKO)).toEqual(SINCE);
  });

  it("have numbers nobody can mistake: letters outside English are matched too, and what can't be seen is left out", async () => {
    const { itemId } = await seedLentItem("Marching jacket", ["114", "\u01301"]);
    expect(await addPiecesAction(itemId, pieces("114\u200b"))).toEqual({ ok: false, errors: ["Number 114 is on the list already, so nothing was added."] });
    expect(await addPiecesAction(itemId, pieces("\u01301"))).toMatchObject({ ok: false, errors: [expect.stringContaining("is on the list already")] });
    expect(await addPiecesAction(itemId, pieces("\u200b"))).toEqual({ ok: false, errors: ["Enter the first number."] });
    expect(await addPiecesAction(itemId, pieces("1\0"))).toEqual(NOT_FROM_PAGE);
  });

  it("never lent can be removed; ever lent, they can't, and while lent they can't be moved", async () => {
    await seedSignedInParent(FAMILY_A);
    const { itemId, pieces: p } = await seedLentItem("Marching jacket", ["114", "115"]);
    expect(await removePieceAction(p["115"])).toEqual({ ok: true, message: "Number 115 removed." });
    expect((await audits())[0]).toMatchObject({ action: "lent.piece.remove", targetId: p["115"], before: { item: "Marching jacket", itemId, number: "115" } });
    expect(await removePieceAction(p["115"])).toEqual({ ok: false, errors: ["That piece isn't on the list any more. Reload the page."] });
    const loan = await seedLoan(p["114"]!, FAMILY_A.students[0]!.qboId, keeper.id);
    expect(await movePieceAction(p["114"], "set_aside")).toEqual({ ok: false, errors: ["Number 114 is lent, so it has to come back first."] });
    expect(await piecePage(p["114"]!)).not.toMatch(/Set aside for repair|Retire this piece|Remove this piece/);
    await endLoan(loan, keeper.id);
    expect(await removePieceAction(p["114"])).toEqual({ ok: false, errors: ["Number 114 has been lent, so it can't be removed. Retire it instead."] });
    expect(await piecePage(p["114"]!)).not.toContain("Remove this piece");
  });

  it("have one open loan at most, held by the database, and a loan that ends lets the next begin", async () => {
    await seedSignedInParent(FAMILY_A);
    const { pieces: p } = await seedLentItem("Marching jacket", ["114"]);
    const first = await seedLoan(p["114"]!, FAMILY_A.students[0]!.qboId, keeper.id);
    await expect(seedLoan(p["114"]!, FAMILY_A.students[1]!.qboId, keeper.id)).rejects.toThrow();
    await endLoan(first, keeper.id);
    await seedLoan(p["114"]!, FAMILY_A.students[1]!.qboId, keeper.id);
    expect(await db.select().from(lentLoan).where(and(eq(lentLoan.pieceId, p["114"]!)))).toHaveLength(2);
  });
});

describe("the pages", () => {
  it("count each item's pieces by where they are, and show All, Lent, Late or Ready to lend", async () => {
    await seedSignedInParent(FAMILY_A);
    await seedSignedInParent(FAMILY_B);
    const { itemId, pieces: p } = await seedLentItem("Marching jacket", ["9", "10", "101", "102", "103", "104"], { size: "M" });
    const [sam, max] = [FAMILY_A.students[0]!, FAMILY_B.students[0]!];
    await seedLoan(p["9"]!, sam.qboId, keeper.id, { backInDays: 5 });
    await seedLoan(p["10"]!, max.qboId, keeper.id, { backInDays: -1 });
    await db.update(lentPiece).set({ state: "set_aside" }).where(eq(lentPiece.id, p["101"]!));
    await db.update(lentPiece).set({ state: "lost" }).where(eq(lentPiece.id, p["102"]!));
    await db.update(lentPiece).set({ state: "retired" }).where(eq(lentPiece.id, p["103"]!));
    await db.update(student).set({ active: false }).where(eq(student.id, await studentRecord(max.qboId)));
    await seedLentItem("Bib pants", []);

    expect(rowsOf(await renderPage(LentItemsPage))).toEqual([["Bib pants", "0", "0", "0", "0", "0", "0"], ["Marching jacket", "5", "2", "1", "1", "1", "1"]]);
    const all = await itemPage(itemId);
    expect(all).toContain("5 pieces: 2 lent, 1 ready to lend, 1 set aside, 1 lost. 1 more retired.");
    expect(rowsOf(all).map((r) => r.slice(0, 3))).toEqual([["9", "M", `Lent to ${sam.name}`], ["10", "M", `Lent to ${max.name}, no longer active`], ["101", "M", "Set aside"], ["102", "M", "Lost"], ["103", "M", "Retired"], ["104", "M", "Ready to lend"]]);
    expect(rowsOf(all).map((r) => /Late/.test(r[3]!))).toEqual([false, true, false, false, false, false]);
    const shown = async (show: string) => rowsOf(await itemPage(itemId, show)).map((r) => r[0]);
    expect(await shown("lent")).toEqual(["9", "10"]);
    expect(await shown("late")).toEqual(["10"]);
    expect(await shown("ready")).toEqual(["104"]);
    expect(await shown("nonsense")).toHaveLength(6);
    expect(await piecePage(p["10"]!)).toContain(`Lent to ${max.name}, no longer active`);
  });

  it("answer Not found for an id that isn't one, and draw no button of a slice not built", async () => {
    const { itemId, pieces: p } = await seedLentItem("Marching jacket", ["114"]);
    for (const id of ["x", crypto.randomUUID(), p["114"]!]) expect(await pageOutcome(LentItemPage, { params: { itemId: id } }), id).toEqual({ notFound: true });
    for (const id of ["x", crypto.randomUUID(), itemId]) expect(await pageOutcome(LentPiecePage, { params: { pieceId: id } }), id).toEqual({ notFound: true });
    for (const html of [await renderPage(LentItemsPage), await itemPage(itemId), await piecePage(p["114"]!)]) expect(html).not.toMatch(/Mark as lost|Bill |remind/i); // nobody has it, so it can't be lost
  });
});
