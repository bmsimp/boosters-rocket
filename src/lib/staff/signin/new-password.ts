// The one check of a new staff password (the staff sign-in spec, section 1), for a set-up, a reset and Your account:
// typed the same twice, the rule, the breach check (found is refused, not checked is taken and said in the caller's
// audit row), then the hash. It is slow, so it is made outside any transaction. Server only.
import "server-only";
import { hashPassword } from "better-auth/crypto";
import { checkBreach, type BreachNotChecked } from "@/lib/parents/breach-check";
import { checkPasswordRule } from "@/lib/parents/password-rule";
import { STAFF_SIGNIN_COPY as COPY } from "./copy";
import { MOST_STAFF_PASSWORD } from "./password-signin";

export type NewStaffPassword = { ok: true; hash: string; notChecked: BreachNotChecked | null } | { ok: false; reason: string; said: string };
const sent = (v: unknown): v is string => typeof v === "string" && v.length <= MOST_STAFF_PASSWORD;

/** `failed`: the caller's words for what no page of ours sends. */
export async function readNewStaffPassword(password: unknown, again: unknown, failed: string): Promise<NewStaffPassword> {
  const no = (reason: string, said: string): NewStaffPassword => ({ ok: false, reason, said });
  if (!sent(password) || !sent(again)) return no("not_a_password", failed);
  if (password !== again) return no("mismatch", COPY.mismatch);
  const rule = checkPasswordRule(password);
  if (!rule.ok) return rule.problem === "too_long" ? no("too_long", COPY.tooLong) : no("too_short", COPY.tooShort);
  const breach = await checkBreach(password);
  if (breach.outcome === "found") return no("breached", COPY.breached);
  return { ok: true, hash: await hashPassword(password), notChecked: breach.outcome === "not_checked" ? breach.why : null };
}
/** What an audit row says of the breach check. */
export const breachSaid = (notChecked: BreachNotChecked | null): Record<string, unknown> => ({ breachChecked: notChecked === null, ...(notChecked ? { breachNotChecked: notChecked } : {}) });
