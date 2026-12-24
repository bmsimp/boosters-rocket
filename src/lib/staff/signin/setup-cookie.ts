// What a staff set-up with a password keeps between its two presses (./setup-password.ts): the password's hash and the
// app's secret, in a cookie of the set-up pages alone, since nothing may be saved until both are done. It is sealed under
// SETTINGS_ENCRYPTION_KEY and bound to the link it is for, so no one reads it, the browser's own scripts included, and it
// opens for no other link. An Admin let back in from setup (./back-in.ts) has one of their own, of that page alone, bound to
// the setup code's session and to them, and so has a new club's first Admin (./first-admin.ts), of setup's pages. It holds no token, and it is worth nothing without the link. Server only.
import "server-only";
import { cookies } from "next/headers";
import { env } from "@/env";
import { secretBox } from "@/lib/crypto/secret-box";
import type { WaitingSetUp } from "./setup-password";

/** How long the app may take to set up, from the password's press. */
export const SET_UP_LIFE_MS = 30 * 60 * 1000;
const MOST_STORED = 2048;
const secure = () => env.APP_URL.startsWith("https://");
/** Where it is kept: a set-up link's pages, setup's page for letting an Admin back in, or setup's own, for the first Admin. */
export type SetUpPlace = "link" | "back-in" | "first-admin";
const PLACES = { link: { name: "br_staff.set_up", path: "/staff/sign-in/set-up" }, "back-in": { name: "br_staff.back_in", path: "/setup/back-in" },
  "first-admin": { name: "br_staff.first_admin", path: "/setup" } } as const;
const nameOf = (at: SetUpPlace) => `${secure() ? "__Secure-" : ""}${PLACES[at].name}`;
const aadOf = (link: string) => `staff-set-up:${link}`;
const attributes = (at: SetUpPlace, maxAge: number) => ({ httpOnly: true, secure: secure(), sameSite: "strict" as const, path: PLACES[at].path, maxAge });

export async function keepSetUp(link: string, waiting: WaitingSetUp, at: SetUpPlace = "link", now = new Date()): Promise<void> {
  const sealed = secretBox().seal(JSON.stringify({ h: waiting.hash, s: waiting.secret, n: waiting.notChecked, x: now.getTime() + SET_UP_LIFE_MS }), aadOf(link));
  (await cookies()).set(nameOf(at), `${sealed.keyId}.${Buffer.from(sealed.ciphertext, "base64").toString("base64url")}`, attributes(at, SET_UP_LIFE_MS / 1000));
}

/** What waits for this link, or null: none, another link's, changed, or over. */
export async function openSetUp(link: string, at: SetUpPlace = "link", now = new Date()): Promise<WaitingSetUp | null> {
  const value = (await cookies()).get(nameOf(at))?.value;
  const [keyId, body] = value && value.length <= MOST_STORED ? value.split(".") : [];
  if (!keyId || !body) return null;
  try {
    const v = JSON.parse(secretBox().open({ keyId, ciphertext: Buffer.from(body, "base64url").toString("base64") }, aadOf(link))) as { h: string; s: string; n: WaitingSetUp["notChecked"]; x: number };
    return v.x > now.getTime() ? { hash: v.h, secret: v.s, notChecked: v.n } : null;
  } catch { return null; }
}

/** A link's taken back, when the browser holds one: the set-up is done, by either way, or its link can't be used. Setup's
 * own isn't, as setting a cookie would draw the page again without the backup codes: with its code void it opens for nothing. */
export async function forgetSetUp(): Promise<void> {
  if ((await cookies()).get(nameOf("link")) === undefined) return;
  (await cookies()).set(nameOf("link"), "", attributes("link", 0));
}
