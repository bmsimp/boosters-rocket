import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { asc, like } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { WITHDRAWAL_REASONS, auditLog, formWithdrawal, type WithdrawalReason } from "@/lib/db/schema";
import { WITHDRAWAL_WORDS, leaveToWithdraw } from "@/lib/forms/withdrawals";
import { runEvidenceJob } from "@/lib/signed-forms/evidence-job";
import { resetDb } from "../helpers/db";
import { startDocumensoStub, type DocumensoStub } from "../helpers/documenso-stub";
import { connectForms } from "../helpers/forms";

/**
 * The documents left for the worker to withdraw in Documenso (form_withdrawal, issue #478), against the stub: silence
 * is waited out however long it lasts, a refusal is counted and ends after eleven, and the audit row and Documenso are
 * told why each was queued. That each source queues its own reason is proven beside that source: forms-signing,
 * forms-signer-gone, signed-forms-staff (a moved student) and turn-signing.
 */
vi.setConfig({ testTimeout: 30_000 });
let stub: DocumensoStub;
beforeAll(async () => { stub = await startDocumensoStub(); });
afterAll(async () => { await stub.close(); });
beforeEach(async () => { await resetDb(); stub.reset(); await connectForms(stub); });
afterEach(() => { vi.restoreAllMocks(); });

const queue = () => db.select().from(formWithdrawal).orderBy(asc(formWithdrawal.createdAt));
const audits = async () => (await db.select().from(auditLog).where(like(auditLog.action, "form.document.withdraw%")).orderBy(asc(auditLog.id))).map((r) => ({ action: r.action, targetId: r.targetId, after: r.after }));

/** A document out for signing in Documenso, left for the worker to withdraw. */
async function left(id: string, reason: WithdrawalReason, o: { anySigned?: boolean } = {}): Promise<string> {
  const template = stub.addTemplate({ signers: 1 });
  stub.envelopes.set(id, { ...structuredClone(template), id, type: "DOCUMENT", status: "PENDING", templateId: template.id });
  await db.transaction((tx) => leaveToWithdraw(tx, { signedIn: "documenso", documentId: id, anySigned: o.anySigned ?? false, reason }));
  return id;
}

describe("an outage", () => {
  it.each([["nothing answers", () => { stub.drop = true; }], ["the proxy in front answers 502", () => { stub.proxyAnswers = 502; }]])("is waited out when %s: twelve wakes count no try, and the document is withdrawn once Documenso answers", async (_how, down) => {
    const id = await left("envelope_waited1", "signed_in_portal");
    down();
    for (let wake = 0; wake < 12; wake++) await runEvidenceJob();
    expect(await queue()).toMatchObject([{ documentId: id, tries: 0 }]);
    expect(await audits()).toEqual([]);
    stub.drop = false; stub.proxyAnswers = null;
    expect((await runEvidenceJob()).withdrawn).toBe(1);
    expect(stub.envelopes.has(id)).toBe(false);
    expect(await queue()).toEqual([]);
    expect(await audits()).toEqual([{ action: "form.document.withdraw", targetId: id, after: { signedIn: "documenso", reason: "signed_in_portal", how: "delete" } }]);
  });

  it.each([
    ["can't be reached", async () => { stub.drop = true; }],
    ["takes too long", async () => {
      const real = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, "timeout").mockImplementation(() => real(100));
      stub.delayMs = 1_000;
    }],
    ["is stopped and its proxy times out", async () => { stub.proxyAnswers = 504; }],
    ["has too many requests", async () => { stub.rateLimitNext = 1; }],
    ["refuses the portal's key", async () => { await connectForms({ origin: stub.origin, token: "api_another" }); }],
  ])("ends the pass at the first document when Documenso %s, counting no try, even for one refused ten times", async (_how, silent) => {
    await left("envelope_first11", "student_moved");
    await left("envelope_second1", "signer_gone");
    await db.update(formWithdrawal).set({ tries: 10 });
    await silent();
    stub.calls.length = 0;
    await runEvidenceJob();
    expect(stub.calls).toHaveLength(1);
    expect((await queue()).map((w) => w.tries)).toEqual([10, 10]);
    expect(await audits()).toEqual([]);
  });

  it("that begins between the read and the withdrawal counts no try either", async () => {
    const id = await left("envelope_between", "student_moved");
    stub.beforeAnswer = { path: `/envelope/${id}`, run: () => { stub.drop = true; } };
    await runEvidenceJob();
    expect(stub.apiCalls("/envelope/delete")).toHaveLength(1);
    expect(await queue()).toMatchObject([{ documentId: id, tries: 0 }]);
  });
});

describe("a document Documenso refuses to withdraw", () => {
  it("ends at the eleventh refusal with an audit row, and never holds up the one queued behind it", async () => {
    const refused = await left("envelope_refused1", "signer_gone"), behind = await left("envelope_behind11", "not_asked_for");
    await db.update(formWithdrawal).set({ createdAt: new Date(Date.now() - 60_000) }).where(like(formWithdrawal.documentId, refused));
    stub.refuseToWithdraw.add(refused);
    expect((await runEvidenceJob()).withdrawn).toBe(1);
    expect(stub.envelopes.has(behind)).toBe(false);
    expect(await queue()).toMatchObject([{ documentId: refused, tries: 1 }]);
    for (let wake = 2; wake <= 10; wake++) await runEvidenceJob();
    expect(await queue()).toMatchObject([{ documentId: refused, tries: 10 }]);
    await runEvidenceJob();
    expect(await queue()).toEqual([]);
    expect(await audits()).toEqual([
      { action: "form.document.withdraw", targetId: behind, after: { signedIn: "documenso", reason: "not_asked_for", how: "delete" } },
      { action: "form.document.withdraw.failed", targetId: refused, after: { signedIn: "documenso", reason: "signer_gone", error: "refused", tries: 11 } },
    ]);
  });
});

describe("why a document is withdrawn", () => {
  it.each(WITHDRAWAL_REASONS)("%s: is in the audit row, and is what Documenso is told", async (reason) => {
    const id = await left("envelope_reason11", reason, { anySigned: true });
    await runEvidenceJob();
    expect(stub.apiCalls("/envelope/cancel").map((c) => c.body)).toEqual([{ envelopeId: id, reason: WITHDRAWAL_WORDS[reason] }]);
    expect(await audits()).toEqual([{ action: "form.document.withdraw", targetId: id, after: { signedIn: "documenso", reason, how: "cancel" } }]);
  });

  it("keeps the first reason when a document is queued twice", async () => {
    const id = await left("envelope_twice111", "signer_gone");
    await db.transaction((tx) => leaveToWithdraw(tx, { signedIn: "documenso", documentId: id, anySigned: false, reason: "student_moved" }));
    expect(await queue()).toMatchObject([{ documentId: id, reason: "signer_gone" }]);
  });
});
