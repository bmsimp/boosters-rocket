// The worker's part in forms (v1 spec §9.2 step 5, as the verification changed it): a signing service's webhooks
// may never arrive, so every few minutes the worker asks the service that is on about each form that is out and not finished, and stores
// what it says. A form every guardian has signed that still isn't sealed after a while has its sealing asked for
// again, by a service that takes that (verification, 1a point 3: Documenso's own sweep stops after six hours).
import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { signatureRequest } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { FORMS_WORKER, readAndStore } from "./requests";
import { signingReady } from "./service";
import { UNFINISHED } from "./states";

export const FORMS_JOB = "forms.check";
/** A form is asked about again when it was last read this long ago. */
export const ASK_EVERY_MS = 5 * 60_000;
/** Signed by everyone this long ago and still not sealed: the portal asks the service to seal it again, and again after the same wait. */
export const SEAL_AGAIN_AFTER_MS = 20 * 60_000;
/** Signed by everyone this long ago and still not sealed: the Health page says so (verification, section 5 point 7). */
export const SEALING_LATE_MS = 60 * 60_000;
/** One wake asks about this many at most, the longest unread first, so a backlog can't hold the worker's minute. */
export const ASK_AT_MOST = 40;

export type FormsCheck = { asked: number; failed: number; completed: number; sealAsked: number };

/** One pass: nothing while no signing service is on and connected. One form's failure never stops the pass for good: the next wake tries it again. */
export async function checkOpenForms(now: Date = new Date()): Promise<FormsCheck> {
  const done: FormsCheck = { asked: 0, failed: 0, completed: 0, sealAsked: 0 };
  const signing = await signingReady();
  if (!signing) return done;
  const due = await db.select().from(signatureRequest)
    .where(and(inArray(signatureRequest.state, [...UNFINISHED]), isNotNull(signatureRequest.documentId), eq(signatureRequest.signedIn, signing.key),
      or(isNull(signatureRequest.checkedAt), lt(signatureRequest.checkedAt, new Date(now.getTime() - ASK_EVERY_MS)))))
    // Longest unread first; two read at the same moment in the order they were made, then by id, so the order never
    // depends on how the database happens to return equal times.
    .orderBy(sql`${signatureRequest.checkedAt} asc nulls first`, asc(signatureRequest.createdAt), asc(signatureRequest.id)).limit(ASK_AT_MOST);
  for (const row of due) {
    const read = await readAndStore(row, signing, { actor: FORMS_WORKER, ip: null });
    done.asked++;
    if (!read.ok) {
      done.failed++;
      // The service can't be reached, or refuses its key: the rest would fail the same way, and the next wake is a minute off.
      if (read.code === "unreachable" || read.code === "timeout" || read.code === "unauthorized") break;
      continue;
    }
    const after = read.row;
    if (after.state === "complete") done.completed++;
    if (!signing.service.sealAgain || after.state !== "signed" || after.documentId === null || after.allSignedAt === null) continue;
    const waited = now.getTime() - Math.max(after.allSignedAt.getTime(), after.sealAskedAt?.getTime() ?? 0);
    if (waited < SEAL_AGAIN_AFTER_MS) continue;
    const asked = await signing.service.sealAgain(after.documentId);
    await db.transaction(async (tx) => {
      await tx.update(signatureRequest).set({ sealAskedAt: now, updatedAt: new Date() }).where(and(eq(signatureRequest.id, after.id), eq(signatureRequest.documentId, after.documentId!)));
      await writeAudit({ actor: FORMS_WORKER, action: "form.seal.ask", targetType: "signature_request", targetId: after.id,
        after: { documentId: after.documentId, signedAt: after.allSignedAt!.toISOString(), accepted: asked.ok, ...(asked.ok ? {} : { code: asked.code }) } }, tx);
    });
    if (asked.ok) done.sealAsked++; else done.failed++;
  }
  if (done.asked > 0) await signing.service.asked?.();
  return done;
}

/** For the Health page: forms out in the signing service and not finished (one signed in the portal waits for a guardian alone, never for a service), and those every guardian signed more than an hour ago that still aren't sealed. */
export async function formsWaiting(now: Date = new Date()): Promise<{ open: number; sealingLate: number }> {
  const rows = await db.select({ state: signatureRequest.state, allSignedAt: signatureRequest.allSignedAt }).from(signatureRequest).where(and(inArray(signatureRequest.state, [...UNFINISHED]), isNotNull(signatureRequest.documentId)));
  return { open: rows.length, sealingLate: rows.filter((r) => r.state === "signed" && r.allSignedAt !== null && now.getTime() - r.allSignedAt.getTime() > SEALING_LATE_MS).length };
}
