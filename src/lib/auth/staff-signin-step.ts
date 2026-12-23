// The step between a right staff password and its second step (the staff sign-in spec, section 3): a cookie of the
// portal's own, HttpOnly and on the staff door's path alone, sealed under SETTINGS_ENCRYPTION_KEY with a name of its own,
// so no other value the portal seals or signs, a parent's step included, reads as one. It is never a session: it names
// whose password was right, which password, and when the step ends, and it leads only to the code's check. Set, read and
// cleared here alone. Server only.
import "server-only";
import type { GenericEndpointContext } from "better-auth";
import { secretBox } from "@/lib/crypto/secret-box";
import { STAFF_STEP_LIFE_MS, type StaffStep } from "@/lib/staff/signin/password-signin";

const AAD = "staff-signin-step";
const PATH = "/api/auth/staff";
const MOST_STORED = 2048;

const cookieOf = (ctx: GenericEndpointContext, maxAge?: number) => {
  const c = ctx.context.createAuthCookie("signin_step", maxAge === undefined ? {} : { maxAge });
  return { name: c.name, attributes: { ...c.attributes, path: PATH, httpOnly: true, sameSite: "lax" as const } };
};

export function setStaffStep(ctx: GenericEndpointContext, step: StaffStep): void {
  const sealed = secretBox().seal(JSON.stringify({ s: step.staffUserId, a: step.authUserId, c: step.credentialId, u: step.credentialUpdatedAt.getTime(), o: step.signedOutSeen, x: step.endsAt.getTime() }), AAD);
  const c = cookieOf(ctx, STAFF_STEP_LIFE_MS / 1000);
  ctx.setCookie(c.name, `${sealed.keyId}.${Buffer.from(sealed.ciphertext, "base64").toString("base64url")}`, c.attributes);
}

/** The step the request carries, sealed by this portal and not yet over, or null. */
export function readStaffStep(ctx: GenericEndpointContext, now = new Date()): StaffStep | null {
  const value = ctx.getCookie(cookieOf(ctx).name);
  const [keyId, body] = typeof value === "string" && value.length <= MOST_STORED ? value.split(".") : [];
  if (!keyId || !body) return null;
  try {
    const v = JSON.parse(secretBox().open({ keyId, ciphertext: Buffer.from(body, "base64url").toString("base64") }, AAD)) as { s: string; a: string; c: string; u: number; o: number; x: number };
    return v.x > now.getTime() && typeof v.o === "number" ? { staffUserId: v.s, authUserId: v.a, credentialId: v.c, credentialUpdatedAt: new Date(v.u), signedOutSeen: v.o, endsAt: new Date(v.x) } : null;
  } catch { return null; }
}

export function clearStaffStep(ctx: GenericEndpointContext): void {
  const c = cookieOf(ctx, 0);
  if (ctx.getCookie(c.name) !== null) ctx.setCookie(c.name, "", c.attributes);
}
