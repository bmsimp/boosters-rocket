// Parent-facing (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): a visitor who opened the club's
// registration link asks for the emailed one (docs/superpowers/specs/2026-12-21-family-registration-design.md, sections 3
// and 6). No session. The answer is the same whatever the address; only which email is sent looks at whether the address
// has a sign-in, and nothing of a family or a student is ever read.
import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { parent, registrationAsk } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { normalizeEmail } from "@/lib/email";
import { alreadyRegisteredMessage, continueRegistrationMessage } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { enterableGuardianRows } from "@/lib/parents/sessions";
import { clubLinkWorks, registrationFull } from "./link";
import { ASK_LIFE_MS } from "./rules";

const ANON: Actor = { door: "parent", id: null, label: null };
const NOBODY = "00000000-0000-0000-0000-000000000000";
/** The most an address field may hold as sent. */
const MOST_ASKED = 320;

/** What is stored for an emailed link: keyed, and under a name of its own, so no other link is ever found by it. */
export const hashAskToken = (token: string): string => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`registration-ask:${token}`).digest("hex");
/** The key an address's count is kept under, never the address. */
const hashAsked = (address: string): string => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`registration-email:${address}`).digest("hex");
const portal = () => env.APP_URL.replace(/\/+$/, "");

/** `asked`: the one answer, whatever became of it. `off` and `full` are about the club's link, the same for everyone. */
export type AskAnswer = "asked" | "off" | "full";

/**
 * One ask. In this order: the club's link (its refusal is the page's own, and counts nothing); whether registration is
 * full; the limits, per IP address first (skipped when it is unknown), then per address under its keyed hash, then the
 * club's for the day, which counts every ask that got that far, so a full day says nothing about one address; the
 * reads, made for a fixed nobody when the address is nobody's; and one transaction with one keyed hash and the ask's
 * audit row, which holds no address. The mail goes out in `delivery`, which the caller must not await.
 */
export async function askToRegister(clubToken: unknown, rawEmail: unknown, ip: string | null, now = new Date()): Promise<{ answer: AskAnswer; delivery: Promise<void> }> {
  const done = (answer: AskAnswer, delivery: Promise<void> = Promise.resolve()) => ({ answer, delivery });
  const link = await clubLinkWorks(clubToken);
  if (!link) return done("off");
  if (await registrationFull(link.hash, now)) return done("full");
  if (typeof rawEmail !== "string" || rawEmail.length > MOST_ASKED) return done("asked");
  const refused = (limit: "ip" | "email") => writeAudit({ actor: ANON, action: "registration.asked", after: { mailed: "none", reason: "rate_limited", limit }, ip });

  const byIp = ip === null ? "taken" : await takeRateLimit("register_ask_ip", ip, now);
  if (byIp !== "taken") { if (byIp === "first_refusal") await refused("ip"); return done("asked"); }
  const email = normalizeEmail(rawEmail);
  const byAddress = await takeRateLimit("register_ask_email", hashAsked(email ?? rawEmail.trim().toLowerCase()), now);
  if (byAddress !== "taken") { if (byAddress === "first_refusal") await refused("email"); return done("asked"); }
  if (email === null) return done("asked");
  if ((await takeRateLimit("register_ask_day", link.hash, now)) !== "taken") return done("full");

  const [person] = await db.select({ id: parent.id, blocked: parent.blocked }).from(parent).where(eq(parent.email, email));
  const signsIn = (await enterableGuardianRows(person?.id ?? NOBODY)).length > 0;
  const mailed = person?.blocked ? "none" as const : signsIn ? "has_sign_in" as const : "continue" as const;
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashAskToken(token);
  await db.transaction(async (tx) => {
    if (mailed === "continue") await tx.insert(registrationAsk).values({ email, tokenHash, expiresAt: new Date(now.getTime() + ASK_LIFE_MS), createdAt: now });
    await writeAudit({ actor: ANON, action: "registration.asked", after: { mailed }, ip }, tx);
  });
  if (mailed === "none") return done("asked");
  const send = async () => {
    const brand = await currentBrand();
    await sendMail(mailed === "continue" ? continueRegistrationMessage(brand, email, { link: `${portal()}/sign-in/register/continue/${token}` })
      : alreadyRegisteredMessage(brand, email, { link: `${portal()}/sign-in` }), { purpose: mailed === "continue" ? "registration_continue" : "registration_has_sign_in" });
  };
  return done("asked", send().catch(() => undefined)); // a failed send is audited by sendMail(); the visitor is told nothing
}
