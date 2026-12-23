import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string; attachments?: unknown[] };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { mail.outbox.push(m); } }));

import { asParent, asStaff, pageOutcome, renderPage, revalidatedPaths, signedOut } from "../helpers/signed-in";
import { createHash } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, formSignature, formVersion, guardian, requirement, signatureRequest, signedFormCopy, signedFormEvidence, signedFormFile, student } from "@/lib/db/schema";
import type { ParentCtx } from "@/lib/guards";
import FormPage from "@/app/(parent)/forms/[id]/page";
import FormsPage from "@/app/(parent)/forms/page";
import RecordPage from "@/app/(parent)/forms/[id]/record/page";
import { agreeToSignAction, signFormAction } from "@/app/(parent)/forms/actions";
import RequirementPage from "@/app/staff/(app)/seasons/[id]/requirements/[requirementId]/page";
import { saveFormWordsAction } from "@/app/staff/(app)/seasons/form-actions";
import EvidencePage from "@/app/staff/(app)/forms/evidence/[id]/page";
import RequestPage from "@/app/staff/(app)/forms/requests/[id]/page";
import { startAgainAction } from "@/app/staff/(app)/forms/actions";
import { runEvidenceJob } from "@/lib/signed-forms/evidence-job";
import { signedWhen } from "@/lib/signed-forms/copies";
import { remindNow } from "@/lib/signed-forms/reminders";
import { healthReport } from "@/lib/health/report";
import { blockPerson } from "@/lib/parents/people";
import { removeGuardian } from "@/lib/parents/guardians";
import { createSeason } from "@/lib/seasons/setup";
import { findMyForm, loadMyForms } from "@/lib/forms/my-forms";
import { openMyForm } from "@/lib/forms/signing";
import { CHANGED_WHILE_READING, signMyForm } from "@/lib/forms/sign-here";
import { SAVED_SINCE, newestVersion } from "@/lib/forms/words";
import { checkWords } from "@/lib/forms/words-check";
import { formsForMovedStudent } from "@/lib/forms/moved";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { isUuid } from "@/lib/seasons/ids";
import { loadMyFamily } from "@/lib/parents/my-family";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { documensoOn, groupOf, requestNow, saveWords, seedFormRequirement, seedPortalForm, wordsBody } from "../helpers/forms";
import { familyRecord, studentRecord } from "../helpers/volunteer";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { seedParentSettings } from "../helpers/roster-cache";
import { seedSeason, type SeededSeason } from "../helpers/season";

/**
 * A form signed in the portal itself (docs/superpowers/specs/2026-12-21-signing-design.md): staff write its words, a
 * guardian reads them and types their name, and the record is kept in the same transaction. No Documenso is set up in
 * any of these tests, and nothing leaves the portal.
 */
const textOf = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
const ctxOf = (identity: SeededParent["identity"], ip = "203.0.113.50"): ParentCtx => ({ ...identity, ip });
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const signatures = (requestId: string) => db.select().from(formSignature).where(eq(formSignature.requestId, requestId)).orderBy(asc(formSignature.id));
const NOT_YOURS = { ok: false, errors: ["That form isn't here. Go back to Forms and open it again."] };
const OP = (id: string) => ({ actor: { door: "staff" as const, id, label: "staff@club.example" }, ip: null });

type Scene = { a: SeededParent; ctx: ParentCtx; season: SeededSeason; requirementId: string; id: string };
async function scene(o: { appliesTo?: "family" | "student"; signers?: "any" | "every" } = {}): Promise<Scene> {
  const a = await seedSignedInParent(FAMILY_A), ctx = ctxOf(a.identity);
  const season = await seedSeason({ name: "Fall", steps: [{ name: "Forms" }] });
  const requirementId = await seedPortalForm({ stepId: season.stepIds.Forms!, title: "Travel consent", appliesTo: o.appliesTo ?? "student", signers: o.signers, required: true, words: ["My student may travel with the band."] });
  return { a, ctx, season, requirementId, id: await requestIdFor(ctx, o.appliesTo === "family" ? FAMILY_A.family.qboId : FAMILY_A.students[0]!.qboId) };
}
async function requestIdFor(ctx: ParentCtx, subjectQboId: string): Promise<string> {
  const forms = (await loadMyForms(ctx, (await loadMyFamily(ctx))!))!;
  return (await groupOf(forms.groups, subjectQboId))!.forms[0]!.requestId!;
}
const open = async (ctx: ParentCtx, id: string) => openMyForm(ctx, (await findMyForm(ctx, id))!);
/** The version an editor opened now would be on. */
const basis = async (requirementId: string) => isUuid(requirementId) ? (await newestVersion(requirementId))?.id ?? null : null;
const newest = async (requirementId: string) => (await newestVersion(requirementId))!;
/** Agrees and signs as this guardian, through the actions the page's buttons call. */
async function sign(ctx: ParentCtx, id: string, versionId: string, name = "Ansgar Alderquist") {
  asParent(ctx);
  expect((await agreeToSignAction(id)).ok).toBe(true);
  return signFormAction(id, versionId, name);
}
const secondGuardian = async () => { const s = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Astrid Alderquist", email: "astrid.alderquist@family-a.example" }); return ctxOf(s.identity, "198.51.100.7"); };

/** Families A and B, each with a parent signed in, and a form for one of A's students with what moving that student to B takes. */
async function twoFamilies() { return { a: await seedSignedInParent(FAMILY_A), b: await seedSignedInParent(FAMILY_B) }; }
async function movable(a: SeededParent, o: { signers?: "any" | "every" } = {}) {
  const season = await seedSeason({ name: "Fall", steps: [{ name: "Forms" }] });
  const requirementId = await seedPortalForm({ stepId: season.stepIds.Forms!, title: "Travel consent", appliesTo: "student", signers: o.signers, required: true, words: ["My student may travel with the band."] });
  const customer = FAMILY_A.students[0]!.qboId;
  return { requirementId, id: await requestIdFor(ctxOf(a.identity), customer),
    move: { studentId: await studentRecord(customer), fromFamilyId: await familyRecord(FAMILY_A.family.qboId), toFamilyId: await familyRecord(FAMILY_B.family.qboId) } };
}

/** The move itself, as the portal saves it: the student's family, and their forms in the same transaction. */
const moveStudent = (move: Awaited<ReturnType<typeof movable>>["move"]) => db.transaction(async (tx) => {
  await tx.update(student).set({ familyId: move.toFamilyId }).where(eq(student.id, move.studentId));
  await formsForMovedStudent(tx, move);
});

beforeEach(async () => { await resetDb(); mail.outbox.length = 0; });

describe("staff write a form", () => {
  it("saves the words as version 1, then a new version only when they change, and audits each save", async () => {
    const admin = await seedStaff({ email: "admin@club.org", name: "Ada", admin: true });
    const season = await seedSeason({ name: "Fall", steps: [{ name: "Forms" }] });
    const id = await seedFormRequirement({ stepId: season.stepIds.Forms!, title: "Travel consent", appliesTo: "student", form: null });
    asStaff(admin);
    const page = () => renderPage(RequirementPage, { params: { id: season.seasonId, requirementId: id } });
    const before = textOf(await page());
    expect(before).toContain("Don't ask for allergies, medicines or other health details: signed forms are kept for good.");
    expect(before).toContain("Have the club's lawyer read the words before families sign them.");
    expect(before).toContain("Families can sign this form as soon as you save it.");
    expect(before).not.toContain("Signed in Documenso");

    expect(await saveFormWordsAction(id, wordsBody("Ride the bus."), "any", await basis(id))).toEqual({ ok: true, message: "Saved. Families can sign it now." });
    expect(revalidatedPaths()).toContain("/");
    const v1 = await newest(id);
    expect(v1).toMatchObject({ n: 1, savedBy: admin.id, sha256: createHash("sha256").update(v1.body).digest("hex") });
    // Who must sign alone: the same words, so the same version.
    expect((await saveFormWordsAction(id, wordsBody("Ride the bus."), "every", await basis(id))).ok).toBe(true);
    expect((await newest(id)).id).toBe(v1.id);
    expect((await db.select().from(requirement).where(eq(requirement.id, id)))[0]!.form).toEqual({ signedIn: "portal", signers: "every" });
    expect((await saveFormWordsAction(id, wordsBody("Ride the bus both ways."), "every", await basis(id))).ok).toBe(true);
    expect((await newest(id)).n).toBe(2);
    expect((await audits("forms.words.save")).map((r) => (r.after as { version: number }).version)).toEqual([1, 1, 2]);
    const after = textOf(await page());
    expect(after).toContain("Ride the bus both ways.");
    expect(after).toContain("How it's signed In the portal Who must sign Every guardian who has a sign-in");
    expect(after).toContain("Change the form");
  });

  it("refuses words with nothing in them, a picture, an unsafe link, another kind of requirement and a caller with no permission", async () => {
    const admin = await seedStaff({ email: "admin@club.org", name: "Ada", admin: true });
    const season = await seedSeason({ name: "Fall", steps: [{ name: "Forms", requirements: [{ kind: "checklist", title: "Tick", appliesTo: "family" }] }] });
    const id = await seedPortalForm({ stepId: season.stepIds.Forms!, title: "Travel consent", appliesTo: "student" });
    asStaff(admin);
    expect(await saveFormWordsAction(id, wordsBody("   "), "any", await basis(id))).toEqual({ ok: false, errors: ["Write the words families will sign."] });
    expect((await saveFormWordsAction(id, { type: "doc", content: [{ type: "image", attrs: { attachment: crypto.randomUUID(), alt: null } }] }, "any", await basis(id))).ok).toBe(false);
    expect((await saveFormWordsAction(id, { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] }] }] }, "any", await basis(id))).ok).toBe(false);
    expect((await saveFormWordsAction(season.requirementIds.Tick!, wordsBody("Words"), "any", await basis(season.requirementIds.Tick!))).ok).toBe(false);
    for (const bad of [["x", wordsBody("a"), "any"], [id, "text", "any"], [id, wordsBody("a"), "all"]] as const) expect((await saveFormWordsAction(bad[0], bad[1], bad[2] as "any", await basis(bad[0]))).ok).toBe(false);
    expect((await newest(id)).n).toBe(1);
    asStaff(await seedStaff({ email: "nobody@club.org", name: "Nobody" }));
    await expect(saveFormWordsAction(id, wordsBody("New"), "any", await basis(id))).rejects.toThrow();
  });

  it("carries the newest words into a season copied from this one, as version 1 of a form of its own", async () => {
    const { requirementId } = await scene();
    await saveWords(requirementId, ["The newest words."]);
    const r = await createSeason("Spring", "last", OP((await seedStaff({ email: "a@club.org", admin: true })).id));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const copies = (await db.select().from(formVersion)).filter((v) => v.requirementId !== requirementId);
    expect(copies).toMatchObject([{ n: 1, sha256: (await newest(requirementId)).sha256 }]);
  });
});

describe("words saved from two pages", () => {
  it("refuses a save made on words someone has replaced since, and keeps theirs", async () => {
    const { requirementId } = await scene();
    const opened = (await newest(requirementId)).id;
    asStaff(await seedStaff({ email: "s@club.org", admin: true }));
    expect((await saveFormWordsAction(requirementId, wordsBody("The lawyer's words."), "any", opened)).ok).toBe(true);
    const theirs = await newest(requirementId);
    for (const stale of [opened, null, crypto.randomUUID()]) expect(await saveFormWordsAction(requirementId, wordsBody("My student may travel with the band."), "every", stale)).toEqual({ ok: false, errors: [SAVED_SINCE] });
    expect((await saveFormWordsAction(requirementId, wordsBody("x"), "any", "x")).ok).toBe(false);
    expect(await newest(requirementId)).toEqual(theirs);
    expect((await db.select().from(requirement).where(eq(requirement.id, requirementId)))[0]!.form).toEqual({ signedIn: "portal", signers: "any" });
  });

  it("refuses words that would be too long to read back once their links are written out", async () => {
    const links = Array.from({ length: 60 }, (_, i) => ({ type: "paragraph", content: [{ type: "text", text: "a", marks: [{ type: "link", attrs: { href: `https://club.example/${i}/${"é".repeat(300)}` } }] }] }));
    expect(checkWords({ type: "doc", content: links }).ok).toBe(false);
    expect(checkWords({ type: "doc", content: links.slice(0, 2) }).ok).toBe(true);
  });
});

describe("a guardian signs", () => {
  it("shows the consent, then the words and the name, then the thanks, and keeps the signature and its record together", async () => {
    const { ctx, id, requirementId } = await scene();
    asParent(ctx);
    expect(textOf(await renderPage(FormsPage))).not.toContain("aren't ready to sign yet");
    const page = async () => textOf(await renderPage(FormPage, { params: { id } }));
    expect(await page()).not.toContain("My student may travel");
    const v = await newest(requirementId);
    // Not before the consent.
    expect(await signFormAction(id, v.id, "Ansgar")).toMatchObject({ ok: false });
    expect((await agreeToSignAction(id)).ok).toBe(true);
    const read = await page();
    expect(read).toContain("Read and sign Not signed yet");
    expect(read).toContain(`My student may travel with the band. Signing for ${FAMILY_A.students[0]!.name} Type your full name`);
    expect(await signFormAction(id, v.id, "  \u0000 ")).toEqual({ ok: false, errors: ["Type your full name to sign this form."] });
    expect(await signFormAction(id, v.id, "a".repeat(201))).toMatchObject({ ok: false });
    expect(await signatures(id)).toEqual([]);

    expect((await signFormAction(id, v.id, "  A.   Alderquist ")).ok).toBe(true);
    const [s] = await signatures(id);
    expect(s).toMatchObject({ parentId: ctx.parentId, versionId: v.id, typedName: "A. Alderquist", name: FAMILY_A.parent.name, email: FAMILY_A.parent.email, ip: "203.0.113.50", endedAt: null });
    expect(await requestNow(id)).toMatchObject({ state: "complete", signedIn: "portal", documentId: null, evidenceOwed: false });
    expect(await page()).toContain("This form Signed Thank you! There's nothing more to do. We'll email you a copy. Open the signed form");
    // A second press changes nothing.
    expect((await signFormAction(id, v.id, "Someone else")).ok).toBe(true);
    expect(await signatures(id)).toHaveLength(1);

    const [e] = await db.select().from(signedFormEvidence).where(eq(signedFormEvidence.requestId, id));
    const [file] = await db.select().from(signedFormFile).where(eq(signedFormFile.evidenceId, e!.id));
    expect(e).toMatchObject({ signedIn: "portal", documentId: null, formTitle: "Travel consent" });
    expect(file!.kind).toBe("portal_record");
    expect(file!.sha256).toBe(createHash("sha256").update(file!.bytes).digest("hex"));
    const kept = JSON.parse(file!.bytes.toString("utf8"));
    expect(kept).toMatchObject({ form: "Travel consent", words: { version: 1, sha256: v.sha256, text: v.body },
      signatures: [{ nameTyped: "A. Alderquist", nameOnFile: FAMILY_A.parent.name }], consents: [{ parentId: ctx.parentId }] });
    expect(createHash("sha256").update(kept.words.text).digest("hex")).toBe(kept.words.sha256);
    expect(await audits("form.sign")).toHaveLength(1);
    expect(await audits("forms.evidence.stored")).toHaveLength(1);

    const record = await renderPage(RecordPage, { params: { id } });
    expect(textOf(record)).toContain("What was signed My student may travel with the band. Who signed");
    expect(textOf(record)).toContain(`Name on file ${FAMILY_A.parent.name} Name typed A. Alderquist Signed`);
    expect(record).not.toContain(file!.sha256); // the code is in the guardian's email alone
  });

  it("asks the guardian to read again when the words changed while they read, and signs nothing", async () => {
    const { ctx, id, requirementId } = await scene();
    const old = await newest(requirementId);
    asParent(ctx);
    await agreeToSignAction(id);
    await saveWords(requirementId, ["New words."]);
    expect(await signFormAction(id, old.id, "Ansgar")).toEqual({ ok: false, errors: [CHANGED_WHILE_READING], changed: true });
    expect(revalidatedPaths()).toContain("/forms/[id]");
    expect(await signatures(id)).toEqual([]);
    expect((await signFormAction(id, (await newest(requirementId)).id, "Ansgar")).ok).toBe(true);
  });

  it("asks every guardian where staff chose so: the second signs the words the first did, whatever was saved since", async () => {
    const { ctx, id, requirementId } = await scene({ signers: "every" });
    const other = await secondGuardian();
    const v1 = await newest(requirementId);
    expect((await sign(ctx, id, v1.id)).ok).toBe(true);
    expect(await requestNow(id)).toMatchObject({ state: "waiting", signersMode: "every" });
    expect(textOf(await renderPage(FormPage, { params: { id } }))).toContain("Waiting for another guardian Thank you, you've signed. It still needs Astrid Alderquist to sign, and then we'll email you a copy.");
    expect(await db.select().from(signedFormEvidence)).toEqual([]);
    await saveWords(requirementId, ["New words."], "any"); // neither the words nor who must sign change for a form begun
    asParent(other);
    await agreeToSignAction(id);
    expect((await open(other, id)).step).toMatchObject({ kind: "read", versionId: v1.id });
    expect(await signFormAction(id, (await newest(requirementId)).id, "Astrid")).toMatchObject({ ok: false, changed: true });
    expect((await signFormAction(id, v1.id, "Astrid Alderquist")).ok).toBe(true);
    expect((await requestNow(id)).state).toBe("complete");
    expect(await db.select().from(signedFormEvidence)).toHaveLength(1);
  });

  it("keeps the title each guardian signed under, when staff rename the form between them", async () => {
    const { ctx, id, requirementId } = await scene({ signers: "every" });
    const other = await secondGuardian(), v = await newest(requirementId);
    await sign(ctx, id, v.id);
    await db.update(requirement).set({ title: "Travel waiver and release" }).where(eq(requirement.id, requirementId));
    await sign(other, id, v.id, "Astrid");
    const [file] = await db.select().from(signedFormFile);
    const record = JSON.parse(file!.bytes.toString("utf8"));
    expect(record.form).toBe("Travel waiver and release");
    expect(record.signatures.map((s: { formTitle: string }) => s.formTitle)).toEqual(["Travel consent", "Travel waiver and release"]);
  });

  it("offers nothing to sign when the stored words can't be read, and takes no signature on them", async () => {
    const { ctx, id, requirementId } = await scene();
    const v = await newest(requirementId);
    await db.update(formVersion).set({ body: "{}" }).where(eq(formVersion.id, v.id));
    asParent(ctx); await agreeToSignAction(id);
    expect((await open(ctx, id)).step).toEqual({ kind: "not_ready" });
    expect((await signFormAction(id, v.id, "Ansgar")).ok).toBe(false);
    expect(await signatures(id)).toEqual([]);
  });

  it("gives up calmly when a roster read holds the records, and signs nothing", async () => {
    const { ctx, id, requirementId } = await scene();
    const v = await newest(requirementId);
    asParent(ctx); await agreeToSignAction(id);
    let let_go = () => {};
    let holding = () => {};
    const held = new Promise<void>((r) => { holding = r; });
    const roster = db.transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock(${RECORDS_LOCK})`); holding(); await new Promise<void>((r) => { let_go = r; }); });
    await held;
    try {
      expect(await signMyForm(ctx, id, v.id, "Ansgar", null)).toEqual({ ok: false, errors: ["We couldn't take your signature just now. Please try again in a few minutes."] });
    } finally { let_go(); await roster; }
    expect(await signatures(id)).toEqual([]);
    expect((await signMyForm(ctx, id, v.id, "Ansgar", null)).ok).toBe(true);
  }, 30_000);

  it("takes two guardians signing at once in turn, and keeps one record", async () => {
    const { ctx, id, requirementId } = await scene({ signers: "every" });
    const other = await secondGuardian(), v = await newest(requirementId);
    asParent(ctx); await agreeToSignAction(id);
    asParent(other); await agreeToSignAction(id);
    const done = await Promise.all([signMyForm(ctx, id, v.id, "Ansgar", null), signMyForm(other, id, v.id, "Astrid", null)]);
    expect(done.map((d) => d.ok)).toEqual([true, true]);
    expect((await requestNow(id)).state).toBe("complete");
    expect(await db.select().from(signedFormEvidence)).toHaveLength(1);
  });

  it("refuses family A every form of family B, whatever is sent, and changes nothing of B's", async () => {
    const { a, b } = await seedTwoFamilies();
    const theirs = b.forms!.portal.id, mine = a.forms!.portal.id;
    const [v] = await db.select().from(formVersion);
    const [open_] = await db.insert(signatureRequest).values({ requirementId: v!.requirementId, familyId: (await requestNow(theirs)).familyId, state: "not_opened" }).onConflictDoNothing().returning();
    expect(open_).toBeUndefined(); // one request for a family and a form
    const before = [await requestNow(theirs), await signatures(theirs)];
    asParent(a.identity);
    for (const id of [...Object.values(b.forms!.ids), theirs, crypto.randomUUID(), "x"]) {
      expect(await signFormAction(id, v!.id, "Mallory"), id).toEqual(NOT_YOURS);
      expect(await pageOutcome(RecordPage, { params: { id } }), id).toEqual({ notFound: true });
    }
    for (const bad of [null, 5, {}, "x".repeat(65)]) expect(await signFormAction(bad as never, v!.id, "M")).toEqual(NOT_YOURS);
    expect(await signFormAction(mine, "not-a-version", "M")).toEqual(NOT_YOURS);
    expect([await requestNow(theirs), await signatures(theirs)]).toEqual(before);
    // One of its own that isn't signed in the portal has no such page either.
    expect(await pageOutcome(RecordPage, { params: { id: a.forms!.ids.complete } })).toEqual({ notFound: true });
    signedOut();
    expect(await pageOutcome(RecordPage, { params: { id: mine } })).toEqual({ redirect: `/sign-in?next=${encodeURIComponent(`/forms/${mine}/record`)}` });
  });
});

describe("a guardian who leaves", () => {
  it("starts the form again when one still to sign is blocked, keeping the signature, ended", async () => {
    const { ctx, id, requirementId } = await scene({ signers: "every" });
    const other = await secondGuardian();
    await sign(ctx, id, (await newest(requirementId)).id);
    const staff = await seedStaff({ email: "a@club.org", admin: true });
    await blockPerson(other.parentId, "Asked to leave", OP(staff.id));
    expect(await requestNow(id)).toMatchObject({ state: "not_opened", signedIn: null, signers: [] });
    expect((await signatures(id)).map((s) => s.endedAt !== null)).toEqual([true]);
    // The one left signs alone.
    asParent(ctx);
    expect((await signFormAction(id, (await newest(requirementId)).id, "Ansgar")).ok).toBe(true);
    expect((await requestNow(id)).state).toBe("complete");
  });

  it("starts an unfinished form again when its student moves, for the new family's guardian to sign the words as they are now", async () => {
    const { a, b } = await twoFamilies();
    const { id, requirementId, move } = await movable(a, { signers: "every" });
    await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Astrid Alderquist", email: "astrid.alderquist@family-a.example" });
    await sign(ctxOf(a.identity), id, (await newest(requirementId)).id);
    await saveWords(requirementId, ["New words."]);
    await moveStudent(move);
    expect(await requestNow(id)).toMatchObject({ state: "not_opened", signedIn: null, familyId: move.toFamilyId, signers: [] });
    expect((await signatures(id)).map((s) => s.endedAt !== null)).toEqual([true]);
    expect((await sign(ctxOf(b.identity), id, (await newest(requirementId)).id, "Benedikt")).ok).toBe(true);
    const [file] = await db.select().from(signedFormFile);
    expect(JSON.parse(file!.bytes.toString("utf8")).signatures).toHaveLength(1);
  });

  it("emails the guardian who signed before their student moved, without the link they can no longer open", async () => {
    const { a, b } = await twoFamilies();
    const { id, requirementId, move } = await movable(a);
    await seedWorkingMail();
    await sign(ctxOf(a.identity), id, (await newest(requirementId)).id);
    await moveStudent(move);
    await runEvidenceJob();
    expect(mail.outbox.map((m) => m.to)).toEqual([FAMILY_A.parent.email]);
    expect(mail.outbox[0]!.text).toContain("My student may travel with the band.");
    expect(mail.outbox[0]!.text).not.toContain("/record");
    asParent(ctxOf(b.identity));
    expect(await pageOutcome(RecordPage, { params: { id } })).toEqual({ notFound: true }); // signed in another family
  });

  it("leaves a complete form as it is when its signer is removed", async () => {
    const { ctx, id, requirementId } = await scene();
    await sign(ctx, id, (await newest(requirementId)).id);
    const [row] = await db.select().from(guardian).where(eq(guardian.parentId, ctx.parentId));
    const staff = await seedStaff({ email: "a@club.org", admin: true });
    await removeGuardian(row!.id, "Left the club", OP(staff.id));
    expect((await requestNow(id)).state).toBe("complete");
    expect((await signatures(id))[0]!.endedAt).toBeNull();
  });
});

describe("staff's screens", () => {
  it("starts a waiting form again for changed words, and never a signed one", async () => {
    const { ctx, id, requirementId } = await scene({ signers: "every" });
    const other = await secondGuardian();
    await sign(ctx, id, (await newest(requirementId)).id);
    const staff = await seedStaff({ email: "a@club.org", name: "Ada", admin: true });
    asStaff(staff);
    const text = textOf(await renderPage(RequestPage, { params: { id } }));
    expect(text).toContain("The form's words changed after a guardian signed");
    expect(text).not.toContain("Documenso");
    expect(await startAgainAction(id, "gone", "")).toMatchObject({ ok: false });
    await saveWords(requirementId, ["New words."], "every");
    expect(await startAgainAction(id, "new_words", "The bus rules")).toEqual({ ok: true, message: "Started again. The family can sign it from their Forms page." });
    expect(await requestNow(id)).toMatchObject({ state: "not_opened", signedIn: null });
    const v2 = (await newest(requirementId)).id;
    asParent(ctx); expect((await signFormAction(id, v2, "Ansgar")).ok).toBe(true);
    expect((await sign(other, id, v2, "Astrid")).ok).toBe(true);
    expect(await db.select().from(formSignature).where(and(eq(formSignature.requestId, id), isNull(formSignature.endedAt)))).toHaveLength(2);
    asStaff(staff);
    expect(await startAgainAction(id, "new_words", "")).toEqual({ ok: false, errors: ["This form is signed. A signed form is the club's record and is never started again."] });
  });

  it("shows the evidence with the words, the name typed and the record code, and nothing of Documenso's", async () => {
    const { ctx, id, requirementId } = await scene();
    await sign(ctx, id, (await newest(requirementId)).id, "A. Alderquist");
    const [e] = await db.select().from(signedFormEvidence);
    const [file] = await db.select().from(signedFormFile);
    asStaff(await seedStaff({ email: "a@club.org", admin: true }));
    const text = textOf(await renderPage(EvidencePage, { params: { id: e!.id } }));
    for (const has of ["Signing record (JSON)", "My student may travel with the band.", "Name typed A. Alderquist", `Record code ${file!.sha256}`]) expect(text).toContain(has);
    expect(text).not.toMatch(/Documenso|[Ss]ealed/);
    expect(await audits("forms.evidence.read")).toHaveLength(1);
  });

  it("reminds with no Documenso, and says nothing is wrong on Health", async () => {
    const { ctx, id, requirementId } = await scene();
    await seedWorkingMail();
    await seedParentSettings({ signin: true });
    const op = OP((await seedStaff({ email: "a@club.org", admin: true })).id);
    expect(await remindNow({ kind: "request", requestId: id }, op)).toMatchObject({ ok: true, counts: { emailed: 1 } });
    expect(mail.outbox[0]).toMatchObject({ to: FAMILY_A.parent.email, subject: "Please sign: Travel consent" });
    await sign(ctx, id, (await newest(requirementId)).id);
    expect(await remindNow({ kind: "request", requestId: id }, op)).not.toMatchObject({ counts: { emailed: 1 } });
    expect((await healthReport()).some((l) => l.key === "forms")).toBe(false); // no signing service is on
    await documensoOn();
    expect((await healthReport()).find((l) => l.key === "forms")).toMatchObject({ state: "off", says: "Not set up. Forms signed in the portal don't need it." });
  });
});

describe("the emailed copy", () => {
  it("goes once to each guardian who signed, with the words, who signed and the record's code", async () => {
    const { ctx, id, requirementId } = await scene();
    await secondGuardian();
    await seedWorkingMail();
    await sign(ctx, id, (await newest(requirementId)).id, "A. Alderquist");
    await runEvidenceJob(); await runEvidenceJob();
    expect(mail.outbox.map((m) => m.to)).toEqual([FAMILY_A.parent.email]);
    const m = mail.outbox[0]!, [file] = await db.select().from(signedFormFile);
    expect(m.subject).toBe("Signed: Travel consent");
    expect(m.attachments).toBeUndefined();
    for (const has of [`Thank you for signing Travel consent for ${FAMILY_A.students[0]!.name}.`, "What was signed\n\nMy student may travel with the band.", `Who signed\n\n${FAMILY_A.parent.name}, on `, "Name typed: A. Alderquist",
      `/forms/${id}/record`, `Record code: ${file!.sha256}\n\nKeep this email.`]) expect(m.text).toContain(has);
    expect(m.html).toContain(file!.sha256);
    expect(await db.select().from(signedFormCopy)).toMatchObject([{ outcome: "sent", how: "words" }]);
  });

  it("draws the words' own markup characters as text", async () => {
    const { ctx, id, requirementId } = await scene();
    await saveWords(requirementId, ["<script>alert(1)</script> & more"]);
    await seedWorkingMail();
    await sign(ctx, id, (await newest(requirementId)).id, "<b>A</b>");
    await runEvidenceJob();
    expect(mail.outbox[0]!.html).not.toMatch(/<script|<b>A/);
    expect(await renderPage(RecordPage, { params: { id } })).not.toMatch(/<script>alert|<b>A<\/b>/);
  });
});

it("says an instant in the club's own time, as the email does", () => {
  expect(signedWhen("2027-01-15T01:42:00.000Z", "America/Chicago")).toBe("January 14, 2027 at 7:42 PM");
});
