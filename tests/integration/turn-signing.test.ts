import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, formWithdrawal, requirement, season as seasonTable, setting, signatureRequest, signedFormFile } from "@/lib/db/schema";
import { formsToChase } from "@/lib/staff-home/today";
import { healthReport } from "@/lib/health/report";
import { runDueJobs } from "@/lib/jobs/runner";
import { loadMatrix } from "@/lib/signed-forms/matrix";
import { attachTemplate, SETUP_FIRST } from "@/lib/forms/attach";
import { checkOpenForms } from "@/lib/forms/job";
import { findMyForm } from "@/lib/forms/my-forms";
import { signingReady, stillOn } from "@/lib/forms/service";
import { openMyForm } from "@/lib/forms/signing";
import { formsUsing, leftBehind, signingBlockers, turnOffSigning, turnOnSigning } from "@/lib/settings/turn-signing";
import { getFormsConfig } from "@/plugins/documenso/settings";
import { INSTALLED, PLUGINS_ON_KEY, settingsOff } from "@/plugins";
import { turnOffSigningAction, turnOffSigningAnywayAction, turnOnSigningAction } from "@/app/staff/(app)/settings/integrations/actions";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import ParentFormPage from "@/app/(parent)/forms/[id]/page";
import SignedFormsPage from "@/app/staff/(app)/forms/page";
import FormRequestPage from "@/app/staff/(app)/forms/requests/[id]/page";
import { startAgainAction } from "@/app/staff/(app)/forms/actions";
import FormsSettingsPage from "@/app/staff/(app)/settings/forms/page";
import FormsSetupPage from "@/app/staff/(app)/settings/forms/setup/page";
import { menuIn } from "../helpers/menu";
import { resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { startDocumensoStub, type DocumensoStub } from "../helpers/documenso-stub";
import { connectForms, formSetting, requestNow, seedFormRequirement, seedPortalForm, seedPortalSigned, seedRequest } from "../helpers/forms";
import { FAMILY_A, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason, type SeededSeason } from "../helpers/season";

/**
 * Turning a signing service on and off (docs/superpowers/specs/2026-12-21-signing-design.md, section 5; slice 7), with
 * Documenso, the one installed. Off is refused while anything is half done there, in words; off, nothing of it is
 * there and nothing is asked of it; every signed form and its settings are kept, and it is on again with one press.
 */
let stub: DocumensoStub;
beforeAll(async () => { stub = await startDocumensoStub(); });
afterAll(async () => { await stub.close(); });

let admin: Awaited<ReturnType<typeof seedStaff>>, a: SeededParent, season: SeededSeason, release: string;
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: "203.0.113.9" });
const stored = async () => (await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]?.value;
const audits = async (...actions: string[]) => db.select().from(auditLog).where(inArray(auditLog.action, actions)).orderBy(auditLog.id);
const guardianOfA = () => ({ parentId: a.identity.parentId, recipientId: "1", name: "Ana", email: "ana@example.com", signedAt: null });

beforeEach(async () => {
  await resetDb(); stub.reset();
  a = await seedSignedInParent(FAMILY_A);
  season = await seedSeason({ name: "Fall", steps: [{ name: "Forms" }] });
  release = await seedFormRequirement({ stepId: season.stepIds.Forms!, title: "Medical release", appliesTo: "family", form: formSetting({ id: "envelope_t1" }) });
  await connectForms(stub);
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  asStaff(admin);
});

const request = (o: Partial<Parameters<typeof seedRequest>[0]> = {}, requirementId = release) =>
  seedRequest({ requirementId, familyQboId: FAMILY_A.family.qboId, subjectQboId: FAMILY_A.family.qboId, signers: [guardianOfA()], ...o });
const another = (title: string) => seedFormRequirement({ stepId: season.stepIds.Forms!, title, appliesTo: "family", form: formSetting({ id: "envelope_t2" }) });

describe("refused while something is half done", () => {
  it("says each kind once, with where to settle it, on the page and at the press, and changes nothing", async () => {
    const waits = await request({ state: "waiting" });
    await request({ state: "signed" }, await another("Trip consent"));
    await request({ state: "complete" }, await another("Photo release"));
    await db.insert(formWithdrawal).values({ signedIn: "documenso", documentId: "envelope_left", anySigned: false });
    const before = await stored();
    const words = [
      "1 form is waiting for a signature in Documenso. Wait for it to be signed, or start it again, then try again.",
      "1 signed form is still being sealed by Documenso. Wait for it, then try again.",
      "1 signed form's copy isn't kept in the portal yet. Wait for it, then try again.",
      "1 document is still to be withdrawn from Documenso. Wait for it, then try again.",
    ];
    expect((await signingBlockers("documenso")).map((b) => [b.words, b.fix.href])).toEqual([
      [words[0], `/staff/forms/requests/${waits}`], [words[1], "/staff/settings/health"], [words[2], "/staff/settings/health"], [words[3], "/staff/settings/health"]]);
    expect(await turnOffSigningAction("documenso")).toEqual({ ok: false, errors: words });
    expect(await stored()).toEqual(before);
    expect(await audits("plugins.signing.off")).toEqual([]);
    const html = await renderPage(FormsSettingsPage as Page);
    expect(html).toContain("Not yet");
    expect(html).toContain("Open the form");
    expect(html).not.toContain("Turn off Documenso</button>");
  });

  it("counts more than one in the plural", async () => {
    await request({ state: "waiting" });
    await request({ state: "waiting" }, await another("Trip consent"));
    expect((await signingBlockers("documenso")).map((b) => b.words)).toEqual(["2 forms are waiting for a signature in Documenso. Wait for them to be signed, or start them again on Signed forms, then try again."]);
  });

  it("is not held up by a form signed in the portal, a declined one, or one whose evidence is kept", async () => {
    const here = await seedPortalForm({ stepId: season.stepIds.Forms!, title: "Band room rules", appliesTo: "family" });
    await seedPortalSigned({ requirementId: here, familyQboId: FAMILY_A.family.qboId, subjectQboId: FAMILY_A.family.qboId, subjectName: "Family A", guardian: { parentId: a.identity.parentId, name: "Ana", email: "ana@example.com" } });
    await request({ state: "declined" });
    await request({ state: "complete", evidenceOwed: false }, await another("Photo release"));
    expect(await signingBlockers("documenso")).toEqual([]);
    expect((await turnOffSigning("documenso", op())).ok).toBe(true);
  });

  it("waits for a document being stored at that moment, and then counts it", async () => {
    const id = await request();
    let stop!: () => void;
    const held = new Promise<void>((r) => { stop = r; });
    let ready!: () => void;
    const has = new Promise<void>((r) => { ready = r; });
    const storing = db.transaction(async (tx) => {
      expect(await stillOn(tx, "documenso")).toBe(true);
      await tx.update(signatureRequest).set({ state: "waiting", signedIn: "documenso", documentId: "envelope_new" }).where(eq(signatureRequest.id, id));
      ready(); await held;
    });
    await has;
    const off = turnOffSigning("documenso", op());
    await untilALockIsAwaited();
    stop();
    await storing;
    expect(await off).toMatchObject({ ok: false, blockers: [{ key: "waiting" }] });
    expect(await signingReady()).not.toBeNull();
  });

  it("hands a document that was begun and never finished to the worker to withdraw, and waits for that", async () => {
    const id = await request();
    await db.update(signatureRequest).set({ signedIn: "documenso", documentId: "envelope_begun" }).where(eq(signatureRequest.id, id));
    expect(await turnOffSigning("documenso", op())).toMatchObject({ ok: false, blockers: [{ key: "withdrawing" }] });
    expect(await requestNow(id)).toMatchObject({ state: "not_opened", documentId: null, signedIn: null });
    expect(await db.select().from(formWithdrawal)).toMatchObject([{ signedIn: "documenso", documentId: "envelope_begun", anySigned: false, reason: "never_finished" }]);
    expect(await audits("form.document.withdraw")).toMatchObject([{ targetId: id }]);
    // One an open holds at this moment is that open's to finish.
    await db.delete(formWithdrawal);
    await db.update(signatureRequest).set({ signedIn: "documenso", documentId: "envelope_now", preparingAt: new Date() }).where(eq(signatureRequest.id, id));
    expect(await turnOffSigning("documenso", op())).toMatchObject({ ok: false, blockers: [{ key: "waiting" }] });
    expect(await requestNow(id)).toMatchObject({ documentId: "envelope_now" });
  });
});

describe("a form the club no longer asks for", () => {
  const nextSeason = async () => { await db.update(seasonTable).set({ isCurrent: false }); await seedSeason({ name: "Next", steps: [{ name: "Forms" }] }); };

  it("is withdrawn by the press when nobody has signed it, so it can't hold turning off up for good", async () => {
    const id = await request({ state: "waiting", documentId: "envelope_lastyear" });
    await nextSeason();
    expect(await signingBlockers("documenso")).toEqual([]); // the button is drawn
    expect(await turnOffSigning("documenso", op())).toMatchObject({ ok: false, blockers: [{ key: "withdrawing" }] });
    expect(await requestNow(id)).toMatchObject({ state: "not_opened", documentId: null });
    expect(await db.select().from(formWithdrawal)).toMatchObject([{ documentId: "envelope_lastyear", anySigned: false, reason: "not_asked_for" }]);
    expect(await audits("form.document.withdraw")).toMatchObject([{ targetId: id }]);
    await db.delete(formWithdrawal); // the worker has withdrawn it
    expect((await turnOffSigning("documenso", op())).ok).toBe(true);
  });

  it("is refused with a link of its own when a guardian has signed it, and never withdrawn", async () => {
    const id = await request({ state: "waiting", documentId: "envelope_half", signers: [{ ...guardianOfA(), signedAt: "2026-11-10T12:00:00.000Z" }, { ...guardianOfA(), recipientId: "2" }] });
    await nextSeason();
    const left = [{ key: "left", fix: { href: `/staff/forms/requests/${id}`, label: "Open the form" },
      words: "1 form the club no longer asks for is waiting for another guardian's signature in Documenso. Start it again, then try again." }];
    expect(await signingBlockers("documenso")).toEqual(left);
    expect(await turnOffSigning("documenso", op())).toMatchObject({ ok: false, blockers: left });
    expect(await requestNow(id)).toMatchObject({ state: "waiting", documentId: "envelope_half" });
  });
});

describe("off", () => {
  const off = async () => { const r = await turnOffSigningAction("documenso"); expect(r).toEqual({ ok: true, message: "Documenso is off.", next: "/staff/settings/integrations?was=documenso" }); };

  it("takes only its key out, audited, and keeps its settings and every signed form", async () => {
    const done = await request({ state: "complete", evidenceOwed: false });
    const before = await stored() as string[], files = await db.select().from(signedFormFile);
    await off();
    expect(await stored()).toEqual(before.filter((k) => k !== "documenso"));
    expect(before).toContain("quickbooks");
    expect(await audits("plugins.signing.off")).toMatchObject([{ actorId: admin.id, permission: "Settings.Integrations.ReadWrite", before: { on: before }, after: { on: ["quickbooks"] } }]);
    expect(await getFormsConfig()).not.toBeNull();
    expect((await requestNow(done)).state).toBe("complete");
    expect(await db.select().from(signedFormFile)).toEqual(files);
  });

  it("leaves nothing of it there: its pages, its Settings item and its Health line, and the worker asks it nothing", async () => {
    const pages: [string, Page][] = [["/staff/settings/forms", FormsSettingsPage as Page], ["/staff/settings/forms/setup", FormsSetupPage as Page]];
    expect(INSTALLED.find((p) => p.key === "documenso")!.pages.map((p) => p.path)).toEqual(pages.map(([p]) => p));
    for (const [path, page] of pages) expect("notFound" in (await pageOutcome(page)), path).toBe(false);
    expect((await healthReport()).map((l) => l.key)).toContain("forms");
    expect(await settingsOff()).not.toContain("forms");
    await off();
    // Work the worker would have, had it been on.
    await request({ state: "waiting", checkedAt: null });
    await request({ state: "complete" }, await another("Photo release"));
    await db.insert(formWithdrawal).values({ signedIn: "documenso", documentId: "envelope_left", anySigned: false });
    stub.calls.length = 0;
    for (const [path, page] of pages) expect(await pageOutcome(page), path).toEqual({ notFound: true });
    expect((await healthReport()).map((l) => l.key)).not.toContain("forms");
    expect(await settingsOff()).toContain("forms");
    await runDueJobs();
    expect(stub.calls).toEqual([]);
    // The same work is done once it is on again: the silence above was the plugin's.
    await turnOnSigning("documenso", op());
    await checkOpenForms();
    expect(stub.calls.length).toBeGreaterThan(0);
  });

  it("reads \"Not ready yet\" to a family whose form uses it, attaches no template, and stores no document", async () => {
    const id = await request();
    await off();
    stub.calls.length = 0;
    const ctx = { ...a.identity, ip: "203.0.113.50" };
    expect((await openMyForm(ctx, (await findMyForm(ctx, id))!)).step).toEqual({ kind: "not_ready" });
    expect(await attachTemplate(release, { template: "envelope_t2", signers: "any" }, op())).toEqual({ ok: false, errors: [SETUP_FIRST] });
    await db.transaction(async (tx) => { expect(await stillOn(tx, "documenso")).toBe(false); });
    expect(stub.calls).toEqual([]);
  });

  it("reads the same to staff, and offers no reminder that could reach nobody", async () => {
    const all = { formId: null, state: null, search: "" };
    const familyA = async () => (await loadMatrix(all))!.families.find((f) => f.rows.some((r) => r.cells.some((c) => c.state !== "not_asked")))!;
    expect(await familyA()).toMatchObject({ remindable: true, rows: [{ cells: [{ state: "not_opened" }] }] });
    const list = () => renderPage(SignedFormsPage as Page, { searchParams: {} });
    expect(menuIn(await list())).toContain("Remind now");
    await off();
    expect(menuIn(await list())).toContain("Remind now (not now)"); // gray
    expect(menuIn(await list())).not.toContain("Remind now");
    expect(await familyA()).toMatchObject({ remindable: false, rows: [{ cells: [{ state: "not_ready" }] }] });
  });

  it("lets staff start a declined form again without asking the service, and says so", async () => {
    const id = await request({ state: "declined", documentId: "envelope_no" });
    const page = async () => (await renderPage(FormRequestPage as Page, { params: { id } })).replaceAll("&#x27;", "'");
    expect(await page()).toContain("The document in Documenso is withdrawn");
    expect(await page()).toContain("Remind now");
    await off();
    stub.calls.length = 0;
    expect(await page()).toContain("The declined document stays in Documenso. The family can sign once staff write the form in the portal, under Seasons.");
    expect(await page()).not.toContain("more than six hours ago");
    expect(await page()).not.toContain("Remind now");
    expect(await startAgainAction(id, "declined", "Staff-only note")).toEqual({ ok: true, message: "Started again. The family can sign once staff write the form in the portal, under Seasons." });
    expect(await requestNow(id)).toMatchObject({ state: "not_opened", documentId: null, signedIn: null });
    expect(await audits("forms.request.restart")).toMatchObject([{ targetId: id, before: { state: "declined", documentId: "envelope_no" }, after: { withdrawn: "left_there", note: "Staff-only note" } }]);
    expect(stub.calls).toEqual([]);
    expect(await db.select().from(formWithdrawal)).toEqual([]);
    // Written in the portal since: the family can sign it at once, and staff read so.
    const here = await seedPortalForm({ stepId: season.stepIds.Forms!, title: "Band room rules", appliesTo: "family" });
    const [written] = await db.select({ form: requirement.form }).from(requirement).where(eq(requirement.id, here));
    await db.update(requirement).set({ form: written!.form }).where(eq(requirement.id, release));
    await db.update(signatureRequest).set({ state: "declined", signedIn: "documenso", documentId: "envelope_no" }).where(eq(signatureRequest.id, id));
    expect(await page()).toContain("The family can sign the form again from their Forms page.");
    expect(await startAgainAction(id, "declined", "")).toEqual({ ok: true, message: "Started again. The family can sign it from their Forms page." });
  });

  it("is refused for one that isn't on, or isn't a signing service", async () => {
    await off();
    for (const key of ["documenso", "quickbooks", "", null, { key: "documenso" }]) expect(await turnOffSigningAction(key), String(key)).toMatchObject({ ok: false });
    expect(await stored()).toEqual(["quickbooks"]);
  });
});

describe("turned off anyway, for a service that is gone for good", () => {
  const signed = "2026-11-10T12:00:00.000Z";
  const halfDone = async () => {
    const waiting = await request({ state: "waiting", documentId: "envelope_half", signers: [{ ...guardianOfA(), signedAt: signed }, { ...guardianOfA(), recipientId: "2" }] });
    const sealing = await request({ state: "signed" }, await another("Trip consent"));
    const complete = await request({ state: "complete" }, await another("Photo release"));
    await db.insert(formWithdrawal).values({ signedIn: "documenso", documentId: "envelope_left", anySigned: false });
    return { waiting, sealing, complete };
  };

  it("is offered only below what holds turning off up, and says what is lost", async () => {
    const page = async () => (await renderPage(FormsSettingsPage as Page)).replaceAll("&#x27;", "'");
    expect(await page()).not.toContain("Turn off Documenso anyway");
    await halfDone();
    expect(await page()).toContain("If Documenso is gone for good, you can turn it off without waiting.");
    expect(await page()).toContain("Turn off Documenso anyway");
    expect(await page()).toContain("The portal loses any signatures on 2 forms Documenso hasn't finished and won't have the signed copy of 1 form, which still counts.");
    expect(await leftBehind("documenso")).toEqual({ unfinished: 2, copies: 1 });
  });

  it("never says no form uses it while an earlier season's is waiting there", async () => {
    await request({ state: "waiting", signers: [{ ...guardianOfA(), signedAt: signed }, { ...guardianOfA(), recipientId: "2" }] });
    await db.update(seasonTable).set({ isCurrent: false });
    await seedSeason({ name: "Next", steps: [{ name: "Forms" }] });
    const html = (await renderPage(FormsSettingsPage as Page)).replaceAll("&#x27;", "'");
    expect(html).toContain("The portal loses any signatures on 1 form Documenso hasn't finished.");
    expect(html).not.toContain("No form uses Documenso now.");
  });

  it("frees every unfinished form, keeps a signed one counting, asks the service nothing, and audits each", async () => {
    const ids = await halfDone();
    await db.update(signatureRequest).set({ completedAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(signatureRequest.id, ids.complete));
    expect((await formsToChase()).evidenceLate).toBe(1);
    stub.calls.length = 0;
    expect(await turnOffSigningAnywayAction("documenso", { unfinished: 2, copies: 1 })).toEqual({ ok: true, message: "Documenso is off.", next: "/staff/settings/integrations?was=documenso" });
    expect(await stored()).toEqual(["quickbooks"]);
    for (const id of [ids.waiting, ids.sealing]) expect(await requestNow(id)).toMatchObject({ state: "not_opened", signedIn: null, documentId: null, signers: [] });
    expect(await requestNow(ids.complete)).toMatchObject({ state: "complete", signedIn: "documenso", evidenceOwed: true });
    const restarts = await audits("forms.request.restart");
    expect(restarts.map((r) => r.targetId).sort()).toEqual([ids.waiting, ids.sealing].sort());
    expect(restarts.find((r) => r.targetId === ids.waiting)).toMatchObject({ actorId: admin.id, before: { state: "waiting", documentId: "envelope_half", signers: [{ signedAt: signed }, { signedAt: null }] }, after: { reason: "turned_off_anyway", withdrawn: "left_there" } });
    expect(await audits("plugins.signing.off")).toMatchObject([{ after: { on: ["quickbooks"], anyway: { unfinished: 2, copies: 1 } } }]);
    expect(stub.calls).toEqual([]);
    // Nobody is told a copy is on its way: not the staff home, the form's page, nor the family.
    expect((await formsToChase()).evidenceLate).toBe(0);
    const staff = await renderPage(FormRequestPage as Page, { params: { id: ids.complete } });
    expect(staff).toContain("Documenso was turned off before the portal kept the signed copy.");
    expect(staff).not.toContain("is being fetched");
    asParent(a.identity);
    const family = (await renderPage(ParentFormPage as Page, { params: { id: ids.complete } })).replaceAll("&#x27;", "'");
    expect(family).toContain("There's no copy to download here. If you need one, just ask the club.");
    expect(family).not.toContain("You can download the signed copy here soon.");
  });

  it("still owes the copy when it is on again", async () => {
    const { complete } = await halfDone();
    expect((await turnOffSigningAnywayAction("documenso", { unfinished: 2, copies: 1 })).ok).toBe(true);
    await turnOnSigning("documenso", op());
    expect((await signingBlockers("documenso")).map((b) => b.key)).toEqual(["unkept", "withdrawing"]);
    expect(await requestNow(complete)).toMatchObject({ evidenceOwed: true });
  });

  it("changes nothing when more is waiting than the dialog said, or for anything the page didn't send", async () => {
    const { waiting } = await halfDone();
    expect(await turnOffSigningAnywayAction("documenso", { unfinished: 1, copies: 1 })).toEqual({ ok: false, errors: ["What is waiting changed since this page was opened. Reload the page and look again."] });
    for (const agreed of [undefined, null, "yes", {}, { unfinished: "2", copies: 1 }, { unfinished: 2 }]) expect(await turnOffSigningAnywayAction("documenso", agreed)).toMatchObject({ ok: false });
    expect(await turnOffSigningAnywayAction("quickbooks", { unfinished: 2, copies: 1 })).toMatchObject({ ok: false });
    expect(await requestNow(waiting)).toMatchObject({ state: "waiting", documentId: "envelope_half" });
    expect(await signingReady()).not.toBeNull();
    expect(await audits("forms.request.restart", "plugins.signing.off")).toEqual([]);
    asStaff(await seedStaff({ email: "helper@club.org" }));
    await expect(turnOffSigningAnywayAction("documenso", { unfinished: 2, copies: 1 })).rejects.toThrow("Not allowed");
  });
});

describe("on", () => {
  it("adds its key, audited, sends the Admin to its setup, and is connected again where its settings were kept", async () => {
    await turnOffSigning("documenso", op());
    const offered = await renderPage(IntegrationsPage as Page, { searchParams: { was: "documenso" } });
    expect(offered).toContain('data-turn-on="documenso"');
    expect(offered).toContain("Free, but the club needs its own server to run it.");
    expect(offered).toContain("Documenso is off. Families can still sign forms in the portal.");
    expect(offered).not.toContain('data-integration="documenso"');
    expect(await turnOnSigningAction("documenso")).toEqual({ ok: true, message: "Documenso is on. Connect it next.", next: "/staff/settings/forms/setup" });
    expect(await stored()).toEqual(["quickbooks", "documenso"]);
    expect(await audits("plugins.signing.on")).toMatchObject([{ before: { on: ["quickbooks"] }, after: { on: ["quickbooks", "documenso"] } }]);
    expect(await signingReady()).toMatchObject({ key: "documenso", name: "Documenso" });
    // On: a row of its own, no offer, and nothing said about one turned off, whatever the address says.
    const row = await renderPage(IntegrationsPage as Page, { searchParams: { was: "documenso" } });
    expect(row).toContain('data-integration="documenso"');
    expect(row).not.toContain('data-turn-on="documenso"');
    expect(row).not.toContain("Documenso is off.");
  });

  it("is refused while one is on, for anything not installed as one, and taken once when pressed twice at once", async () => {
    expect(await turnOnSigning("documenso", op())).toEqual({ ok: false, errors: ["Documenso is on already."] });
    expect(await turnOnSigningAction("quickbooks")).toMatchObject({ ok: false });
    await db.delete(setting).where(eq(setting.key, PLUGINS_ON_KEY));
    await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: [] });
    const both = await Promise.all([turnOnSigning("documenso", op()), turnOnSigning("documenso", op())]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await stored()).toEqual(["documenso"]);
  });

  it("is an Admin's alone, on or off", async () => {
    asStaff(await seedStaff({ email: "helper@club.org" }));
    await expect(turnOffSigningAction("documenso")).rejects.toThrow("Not allowed");
    await expect(turnOnSigningAction("documenso")).rejects.toThrow("Not allowed");
    expect(await signingReady()).not.toBeNull();
  });
});

describe("how many forms use it", () => {
  it("counts the season parents see and those made after it, never one signed in the portal or an earlier season's", async () => {
    expect(await formsUsing("documenso")).toBe(1);
    await seedPortalForm({ stepId: season.stepIds.Forms!, title: "Band room rules", appliesTo: "family" });
    // Saved before a form named its service: Documenso's.
    const old = { ...formSetting({ id: "envelope_t3" }), signedIn: undefined };
    await seedFormRequirement({ stepId: season.stepIds.Forms!, title: "Old one", appliesTo: "family", form: old });
    const later = await seedSeason({ name: "Spring", current: false, steps: [{ name: "Forms" }] });
    await seedFormRequirement({ stepId: later.stepIds.Forms!, title: "Next year", appliesTo: "family", form: formSetting({ id: "envelope_t4" }) });
    const past = await seedSeason({ name: "Last year", current: false, steps: [{ name: "Forms" }] });
    await db.update(seasonTable).set({ createdAt: new Date("2025-08-01T12:00:00Z") }).where(eq(seasonTable.name, "Last year"));
    await seedFormRequirement({ stepId: past.stepIds.Forms!, title: "Past", appliesTo: "family", form: formSetting({ id: "envelope_t5" }) });
    expect(await formsUsing("documenso")).toBe(3);
    expect(await renderPage(FormsSettingsPage as Page)).toContain("Turn off Documenso");
  });
});
