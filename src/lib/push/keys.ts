// The portal's VAPID key pair (docs/agents/push.md): what Apple's, Google's and Mozilla's push services know this portal
// by. Made once, ahead of any need, by the portal itself (no account, nothing for a club to set up): when setup finishes
// and at the worker's wakes (preparePushKeys(), so a new or updated installation has them by its first wake), and still,
// should neither have run, the first time a page or a send needs them,
// and kept in `setting` under PUSH_KEYS_KEY: the public half as it is, the private half sealed with the portal's
// settings key (src/lib/crypto/secret-box.ts). The private half never leaves the server: only the public half is given
// to a page, which hands it to the browser's subscribe.
import "server-only";
import { eq, sql } from "drizzle-orm";
import webpush from "web-push";
import { db } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { secretBox } from "@/lib/crypto/secret-box";

export const PUSH_KEYS_KEY = "push.vapid";
const AAD = "setting:push.vapid";

type Stored = { publicKey: string; privateCiphertext: string; privateKeyId: string };
const isStored = (v: unknown): v is Stored => typeof v === "object" && v !== null
  && typeof (v as Stored).publicKey === "string" && typeof (v as Stored).privateCiphertext === "string" && typeof (v as Stored).privateKeyId === "string";

async function stored(): Promise<Stored | null> {
  const [row] = await db.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY));
  return row && isStored(row.value) ? row.value : null;
}

/**
 * Makes the key pair unless one is kept, under a lock so two first calls at once keep one pair: the second finds the
 * first's. Audited once, when it is made, with no part of either key.
 */
async function ensureKeys(): Promise<Stored> {
  return (await ensureKeysTold()).value;
}

/** ensureKeys(), and whether this call is the one that made the pair. */
async function ensureKeysTold(): Promise<{ value: Stored; made: boolean }> {
  const have = await stored();
  if (have) return { value: have, made: false };
  const made = webpush.generateVAPIDKeys(); // outside the transaction: no lock is held while it is made
  const sealed = secretBox().seal(made.privateKey, AAD);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.push_keys'))`);
    const [row] = await tx.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY));
    if (row && isStored(row.value)) return { value: row.value, made: false };
    const value: Stored = { publicKey: made.publicKey, privateCiphertext: sealed.ciphertext, privateKeyId: sealed.keyId };
    await tx.insert(setting).values({ key: PUSH_KEYS_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    await writeAudit({ actor: { door: "system", id: null, label: "web push" }, action: "push.keys.made", targetType: "setting", targetId: PUSH_KEYS_KEY }, tx);
    return { value, made: true };
  });
}

/**
 * The public half, base64url, for the browser's subscribe. Made first if there is none. Throws when the private half no
 * longer opens (the settings key it was sealed with is gone): a browser subscribed to it could never be sent a push,
 * so the Display page leaves its card out.
 */
export async function pushPublicKey(): Promise<string> {
  const s = await ensureKeys();
  secretBox().open({ ciphertext: s.privateCiphertext, keyId: s.privateKeyId }, AAD);
  return s.publicKey;
}

/**
 * The public half as it is kept, or null when none is made yet or its private half no longer opens. It makes nothing and
 * writes nothing: for Home's offer, since a parent's look at Home records nothing (src/lib/push/offer.ts).
 */
export async function keptPushPublicKey(): Promise<string | null> {
  const s = await stored();
  if (!s) return null;
  try {
    secretBox().open({ ciphertext: s.privateCiphertext, keyId: s.privateKeyId }, AAD);
    return s.publicKey;
  } catch {
    return null;
  }
}

/** Both halves, for signing a push. Made first if there is none. */
export async function pushKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const s = await ensureKeys();
  const box = secretBox();
  const privateKey = box.open({ ciphertext: s.privateCiphertext, keyId: s.privateKeyId }, AAD);
  // Sealed under the settings key before this one (SETTINGS_ENCRYPTION_KEY_PREVIOUS): sealed again under the current
  // one, so the pair outlives the old key's removal. Only the row as it was read is replaced.
  if (s.privateKeyId !== box.currentKeyId) {
    const again = box.seal(privateKey, AAD);
    const value: Stored = { publicKey: s.publicKey, privateCiphertext: again.ciphertext, privateKeyId: again.keyId };
    await db.update(setting).set({ value, updatedAt: new Date() })
      .where(sql`${setting.key} = ${PUSH_KEYS_KEY} and ${setting.value}->>'privateKeyId' = ${s.privateKeyId}`);
  }
  return { publicKey: s.publicKey, privateKey };
}

/**
 * Makes the key pair now unless one is kept, ahead of any need: when setup finishes (src/app/setup/finish/route.ts) and at
 * every wake of the worker (src/lib/jobs/runner.ts), so the first Display page and the first push never make it, and
 * never wait on another's making. A kept pair costs one read (and is sealed again when it was sealed under the
 * settings key before the current one). It never throws: a pair that can't be made now (the
 * database, the settings key) is made at the next wake, and the Health page's line says so meanwhile.
 */
export async function preparePushKeys(): Promise<"kept" | "made" | "failed"> {
  try {
    const have = await stored();
    // Kept under the settings key before this one: sealed again under the current one now (pushKeys() does it).
    if (have && have.privateKeyId !== secretBox().currentKeyId) await pushKeys();
    if (have) return "kept";
    return (await ensureKeysTold()).made ? "made" : "kept";
  } catch {
    return "failed";
  }
}

/**
 * For the Health page: whether the pair is kept, and whether its private half still opens with the settings keys the
 * portal has (it doesn't when the key it was sealed with is gone). Opens it and lets it go; seals nothing again and
 * makes nothing.
 */
export async function pushKeysState(): Promise<"missing" | "ready" | "unreadable"> {
  const s = await stored();
  if (!s) return "missing";
  try {
    secretBox().open({ ciphertext: s.privateCiphertext, keyId: s.privateKeyId }, AAD);
    return "ready";
  } catch {
    return "unreadable";
  }
}
