// Documenso as the portal's signing service: the slot `signing.service` (src/plugins/types.ts), by the recipe verified
// by hand in docs/superpowers/specs/2026-11-15-documenso-verification.md, section 6. Parent code: a guardian's page
// reaches it through the slot, and what it hands back for one is that guardian's alone. Every call takes the address and
// the token as they are saved at that moment, and notes its outcome for the Health page.
import "server-only";
import { createElement } from "react";
import type { SigningAnswer, SigningAsk, SigningEvidence, SigningMade, SigningService, SigningWait } from "@/plugins/types";
import {
  DOCUMENSO_ERRORS, DocumensoError, EMAILS_OFF, PAGE_TIMEOUT_MS, auditLogEntries, cancelEnvelope, deleteEnvelope, deleteRecipient, distributeEnvelope, documensoCode, documentFromTemplate,
  downloadAuditLogPdf, downloadCertificate, downloadItem, envelopeIdIn, findDocumentsByExternalId, getEnvelope, isEnvelopeItemId, listTemplates,
  type CallOptions, type DocumensoConfig, type Envelope, type EnvelopeRecipient,
} from "./client";
import { gone, readDocument } from "./reading";
import { getFormsConfig, noteApiFailure, noteApiOk, noteAsked } from "@/lib/forms/settings";
import { checkTemplate } from "@/lib/forms/template";
import { TemplateHelp } from "./template-help";

export const DATE_FORMAT = "MM/dd/yyyy";
const wait = (o: SigningWait): CallOptions => (o.page ? { timeoutMs: PAGE_TIMEOUT_MS } : {});

/**
 * One call to Documenso, with its outcome noted for the Health page. The error keeps its short code and nothing else.
 * "Nothing with that id" is usually an answer, not an outage: Documenso was reached and replied. But a document the
 * portal made and recorded should be there, so a call for one passes `missingIsFailure` and its 404 is noted as a
 * failure: a token of another team, or the wrong address, answers 404 for every document.
 */
async function asking<T>(call: (config: DocumensoConfig) => Promise<T>, o: { missingIsFailure?: boolean } = {}): Promise<SigningAnswer<T>> {
  const config = await getFormsConfig();
  if (!config) return { ok: false, code: "unauthorized" }; // disconnected since the page asked whether it was ready
  try {
    const value = await call(config);
    await noteApiOk();
    return { ok: true, value };
  } catch (e) {
    const code = documensoCode(e);
    if (code === "not_found" && !o.missingIsFailure) await noteApiOk(); else await noteApiFailure(code);
    return { ok: false, code };
  }
}

const done = async (call: Promise<SigningAnswer<unknown>>): Promise<SigningAnswer<null>> => { const r = await call; return r.ok ? { ok: true, value: null } : r; };

const TEMPLATE: SigningMade = { kind: "refused", why: "template" };
const SERVICE: SigningMade = { kind: "refused", why: "service" };

/**
 * Makes the document for a request: names filled in, the guardians as recipients, any signer the template has beyond
 * them deleted before sending, Documenso's emails switched off by both settings whatever the template says, no expiry,
 * the club's time zone, and the request's own id as externalId. If a call fails after the document exists, it is
 * deleted again.
 */
async function makeDocument(ask: SigningAsk, o: SigningWait): Promise<SigningMade> {
  const PAGE = wait(o);
  // The template as it is now: staff may have changed it in Documenso since they attached it, and a name field that
  // is no longer read-only would let a signer change a name.
  const template = await asking((c) => getEnvelope(c, ask.templateId, PAGE));
  if (!template.ok) return template.code === "not_found" ? TEMPLATE : SERVICE;
  const check = checkTemplate(template.value, ask.appliesTo);
  if (!check.ok) return TEMPLATE;
  const plan = check.plan;
  // A template whose signers changed in Documenso since staff attached it is attached again first: a document made from
  // it could never be the one the attached setting expects, and every open would withdraw it and make it again.
  if (plan.signers.length !== ask.signerRoles) return TEMPLATE;
  const chosen = ask.signers.slice(0, plan.signers.length);

  // A document an earlier try left behind under this request's id (a crash between calls; Documenso's `use` can't be
  // repeated safely), or one the request lost track of. One with a signature on it, or completed, is taken up again;
  // an unsigned one is deleted. One deleted in Documenso is left as it is.
  const left = await asking((c) => findDocumentsByExternalId(c, ask.requestId, PAGE));
  if (!left.ok) return SERVICE;
  for (const old of left.value.filter((e) => e.status === "PENDING" || e.status === "DRAFT" || e.status === "COMPLETED")) {
    const full = await asking((c) => getEnvelope(c, old.id, PAGE));
    if (!full.ok) { if (full.code === "not_found") continue; return SERVICE; }
    if (full.value.externalId !== ask.requestId) continue;
    const reading = readDocument(full.value, "");
    if (reading.anySigned && reading.state === "gone") continue;
    if (reading.state === "complete" || reading.anySigned) return found(full.value);
    const deleted = await asking((c) => deleteEnvelope(c, old.id, PAGE));
    if (!deleted.ok && deleted.code !== "not_found") return SERVICE;
  }

  const everyRole = chosen.length === plan.signers.length;
  const used = await asking((c) => documentFromTemplate(c, {
    envelopeId: plan.templateId, externalId: ask.requestId, distributeDocument: everyRole,
    recipients: chosen.map((s, i) => ({ id: plan.signers[i]!.recipientId, email: s.email, name: s.name })),
    prefillFields: [
      ...plan.subjectFieldIds.map((id) => ({ id, type: "text" as const, value: ask.subjectName })),
      ...chosen.flatMap((s, i) => plan.signers[i]!.nameFieldIds.map((id) => ({ id, type: "text" as const, value: s.name }))),
    ],
    override: { title: ask.title, distributionMethod: "NONE", emailSettings: EMAILS_OFF,
      timezone: ask.timeZone, dateFormat: DATE_FORMAT, envelopeExpirationPeriod: { disabled: true } },
  }, PAGE));
  if (!used.ok) return SERVICE;
  const documentId = used.value.id;
  const undo = async (): Promise<SigningMade> => { await asking((c) => deleteEnvelope(c, documentId, PAGE)); return SERVICE; };
  if (!(await ask.started(documentId))) return undo();
  const ours = matchRecipients(used.value.recipients, chosen);
  if (!ours) return undo();
  // A signer of the template that was left out is still a recipient until it is deleted (verification, 1a point 1),
  // and its fields go with it. It must go before sending: a prefilled recipient can't be changed afterwards.
  for (const extra of used.value.recipients.filter((r) => !ours.some((x) => x.id === r.id))) {
    if (!(await asking((c) => deleteRecipient(c, extra.id, PAGE))).ok) return undo();
  }
  if (!everyRole && !(await asking((c) => distributeEnvelope(c, documentId, PAGE))).ok) return undo();
  return { kind: "made", documentId, status: "PENDING", templateUpdatedAt: plan.updatedAt, recipientIds: ours.map((r) => String(r.id)) };
}

function found(envelope: Envelope): SigningMade {
  return { kind: "found", documentId: envelope.id, status: envelope.status, complete: envelope.status === "COMPLETED",
    signers: envelope.recipients.filter((r) => r.role === "SIGNER").map((r) => ({ recipientId: String(r.id), name: r.name, email: r.email, signed: r.signingStatus === "SIGNED" })) };
}

/** Which of the new document's recipients is each guardian: by address (no two people share one in the portal), else by place. Null when it can't be told. */
function matchRecipients(recipients: readonly EnvelopeRecipient[], chosen: readonly { email: string }[]): EnvelopeRecipient[] | null {
  const inOrder = [...recipients].sort((a, b) => (a.signingOrder ?? Number.MAX_SAFE_INTEGER) - (b.signingOrder ?? Number.MAX_SAFE_INTEGER) || a.id - b.id);
  const ours = chosen.map((s, i) => {
    const byEmail = recipients.filter((r) => r.email.toLowerCase() === s.email.toLowerCase());
    return byEmail.length === 1 ? byEmail[0]! : inOrder[i];
  });
  if (ours.some((r, i) => !r || r.email.toLowerCase() !== chosen[i]!.email.toLowerCase())) return null;
  return new Set(ours.map((r) => r!.id)).size === ours.length ? (ours as EnvelopeRecipient[]) : null;
}

/** Everything Documenso holds as the evidence of one completed document, fetched in full or not at all. */
async function evidence(documentId: string, requestId: string): ReturnType<SigningService["evidence"]> {
  // The outcome is noted once for the whole fetch, whichever of its calls failed.
  let short: "not_complete" | "not_found" | null = null;
  const got = await asking(async (config): Promise<SigningEvidence | null> => {
    const envelope = await getEnvelope(config, documentId);
    // The document must still be this request's, and sealed: only a COMPLETED document has a sealed PDF.
    if (envelope.externalId !== requestId) { short = "not_found"; return null; }
    if (envelope.status !== "COMPLETED") { short = "not_complete"; return null; }
    const items = [...(envelope.envelopeItems ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    if (items.length === 0 || items.some((i) => !isEnvelopeItemId(i.id))) throw new DocumensoError("bad_answer");
    const kept: SigningEvidence = { files: [], originals: [], completedAt: envelope.completedAt };
    for (const [i, item] of items.entries()) {
      kept.files.push({ kind: "sealed_pdf", position: i + 1, itemId: item.id, bytes: await downloadItem(config, item.id, "signed") });
      kept.originals.push({ itemId: item.id, bytes: await downloadItem(config, item.id, "original") });
    }
    kept.files.push({ kind: "certificate_pdf", position: 1, itemId: null, bytes: await downloadCertificate(config, documentId) });
    kept.files.push({ kind: "audit_log_pdf", position: 1, itemId: null, bytes: await downloadAuditLogPdf(config, documentId) });
    kept.files.push({ kind: "audit_log_json", position: 1, itemId: null, bytes: (await auditLogEntries(config, documentId)).json });
    return kept;
  });
  if (!got.ok) return got;
  return got.value ? { ok: true, value: got.value } : { ok: false, code: short ?? "unexpected" };
}

/** The template staff picked, or pasted the address of, read and checked. */
async function checkTyped(typed: string, appliesTo: "family" | "student"): ReturnType<SigningService["checkTemplate"]> {
  const templateId = envelopeIdIn(typed);
  if (!templateId) return { ok: false, errors: ["Choose a template, or paste the address of the template's page in Documenso (it holds an id that starts with envelope_)."] };
  const read = await asking((c) => getEnvelope(c, templateId));
  if (!read.ok) return { ok: false, errors: [read.code === "not_found" ? "Documenso has no template with that id. Open the template in Documenso and copy its address again."
    : `The template couldn't be read. ${read.code === "unexpected" ? "" : DOCUMENSO_ERRORS[read.code]}`.trim()] };
  const check = checkTemplate(read.value, appliesTo);
  if (!check.ok) return check;
  const { plan } = check;
  return { ok: true, template: { templateId: plan.templateId, title: plan.title, updatedAt: plan.updatedAt, signerRoles: plan.signers.length === 2 ? 2 : 1 } };
}

export const documensoService: SigningService = {
  ready: async () => (await getFormsConfig()) !== null,
  templates: async () => { const list = await asking((c) => listTemplates(c)); return list.ok ? list.value : null; },
  checkTemplate: checkTyped,
  templateHelp: async (appliesTo) => createElement(TemplateHelp, { appliesTo }),
  makeDocument,
  read: async (documentId, o) => {
    const got = await asking(async (c) => ({ envelope: await getEnvelope(c, documentId, wait(o)), origin: c.origin }), { missingIsFailure: o.requestId !== null });
    if (!got.ok) return got.code === "not_found" ? { ok: true, value: gone("NOT_FOUND") } : got;
    const { envelope, origin } = got.value;
    return { ok: true, value: o.requestId !== null && envelope.externalId !== o.requestId ? gone("NOT_OURS") : readDocument(envelope, origin) };
  },
  withdraw: (documentId, how, o) => done(asking((c) => (how === "cancel" ? cancelEnvelope(c, documentId, o.reason, wait(o)) : deleteEnvelope(c, documentId, wait(o))))),
  evidence,
  // On a document every recipient has signed, `distribute` sends nothing: it queues the sealing again (verification, 1a point 3).
  sealAgain: (documentId) => done(asking((c) => distributeEnvelope(c, documentId))),
  asked: noteAsked,
};
