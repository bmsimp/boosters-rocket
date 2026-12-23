"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { isParentProviderKey, parseProviderForm, removeProvider, saveProvider, type SaveOutcome } from "@/lib/auth/providers";
import { checkFor } from "@/lib/auth/provider-checks";
import { ACCOUNT_NAMES } from "@/lib/parents/account-providers";
import { switchAccounts } from "@/lib/parents/account-switch";
import { discardPendingCertificate, isCertificateProvider, startCertificateReplacement } from "@/lib/auth/certificates";

const P = "Settings.SignIn.ReadWrite" as const;
const FIELD_NAMES = ["tenantId", "clientId", "secret", "secretExpiresAt"] as const;
const UNKNOWN = { ok: false as const, errors: ["Unknown sign-in."] };
/** The longest value taken from a field: a client secret's own limit, checked before anything reads it. */
const LONGEST = 1024;

/** Check and save the club's Google or Microsoft app for parents. It turns nothing on or off. */
export const saveParentProviderAction = staffAction(P, async (ctx, key: string, form: FormData): Promise<SaveOutcome> => {
  if (typeof key !== "string" || !isParentProviderKey(key) || !(form instanceof FormData)) return UNKNOWN;
  const fields: Record<string, string> = {};
  for (const n of FIELD_NAMES) {
    const v = form.get(n) ?? "";
    if (typeof v !== "string" || v.length > LONGEST) return { ok: false, errors: ["One of those values is too long. Copy it again."] };
    fields[n] = v;
  }
  const parsed = parseProviderForm(key, fields);
  if (!parsed.ok) return parsed;
  const r = await saveProvider(parsed.draft, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, updatedBy: ctx.staffUserId, check: (d) => checkFor(d) });
  revalidatePath("/staff", "layout");
  return r;
});

/**
 * Turn Google or Microsoft on or off for parents. `shown` is how many parents the confirm said would be left with no way
 * in (null to turn on), counted again under the lock.
 */
export const switchParentProviderAction = staffAction(P, async (ctx, key: string, on: boolean, shown: number | null): Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> => {
  if (typeof key !== "string" || !isParentProviderKey(key) || typeof on !== "boolean" || !(shown === null || Number.isSafeInteger(shown))) return UNKNOWN;
  const provider = key === "parent-google" ? "google" : "microsoft";
  const r = await switchAccounts(provider, on, shown, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P });
  revalidatePath("/staff", "layout");
  return r.ok ? { ok: true, message: `${ACCOUNT_NAMES[provider]} for parents is ${on ? "on" : "off"}.` } : r;
});

export const removeParentProviderAction = staffAction(P, async (ctx, key: string): Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> => {
  if (typeof key !== "string" || !isParentProviderKey(key)) return UNKNOWN;
  const r = await removeProvider(key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P });
  revalidatePath("/staff", "layout");
  return r.ok ? { ok: true, message: `The ${key === "parent-google" ? "Google" : "Microsoft"} app is removed.` } : r;
});

/** Replace certificate: a new one to add to the app; the saved one stays in use until Check and switch. */
export const startParentCertificateReplacementAction = staffAction(P, async (ctx, key: string): Promise<SaveOutcome> => {
  if (typeof key !== "string" || !isParentProviderKey(key) || !isCertificateProvider(key)) return UNKNOWN;
  await startCertificateReplacement(key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, createdBy: ctx.staffUserId, permission: P });
  revalidatePath("/staff", "layout");
  return { ok: true };
});

export const discardParentCertificateReplacementAction = staffAction(P, async (ctx, key: string): Promise<SaveOutcome> => {
  if (typeof key !== "string" || !isParentProviderKey(key) || !isCertificateProvider(key)) return UNKNOWN;
  await discardPendingCertificate(key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P });
  revalidatePath("/staff", "layout");
  return { ok: true };
});
