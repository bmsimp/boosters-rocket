import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubLogo } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { pictureSize, strippedPicture, type PictureType } from "@/lib/pictures/picture";
import { CHOOSE_A_PICTURE, LOGO_MAX_BYTES, LOGO_MAX_SIDE, LOGO_REMOVED, LOGO_SAVED, NOT_A_PICTURE, PICTURE_TOO_BIG, type ClubLogo, type LogoBehind } from "@/lib/pictures/club-logo-rules";

// The club's logo (issue 195): one picture kept in the database, shown to everyone in the club bar, on the app icons and
// on the browser tab. It holds no family's data. Every write is one transaction with its audit row, which names the
// picture's type, size and what is behind it, and never holds the picture.

const ONE = "singleton", PERMISSION = "Settings.Club.ReadWrite" as const;
/** Every column a page may read: all but the bytes. */
const FACTS = { version: clubLogo.version, type: clubLogo.type, width: clubLogo.width, height: clubLogo.height, behind: clubLogo.behind };
type Op = { actor: Actor; ip: string | null };
type Result = { ok: true; message: string } | { ok: false; errors: string[] };

/** The logo's facts, read with the club's settings on every page (getClubSettings()); null while there is none. */
export async function logoFacts(): Promise<ClubLogo | null> {
  const [row] = await db.select(FACTS).from(clubLogo).where(eq(clubLogo.id, ONE));
  return row ?? null;
}

/** The picture itself, for its public address and the app icons. */
export async function logoPicture(): Promise<{ version: string; type: PictureType; bytes: Buffer } | null> {
  const [row] = await db.select({ version: clubLogo.version, type: clubLogo.type, bytes: clubLogo.bytes }).from(clubLogo).where(eq(clubLogo.id, ONE));
  return row ?? null;
}

/** The saved logo as its audit row says it. Presses wait for each other, a first save included, so `before` is what this one replaced. */
async function auditedNow(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('booster.club_logo'))`);
  const [row] = await tx.select({ type: clubLogo.type, size: sql<number>`octet_length(${clubLogo.bytes})`.mapWith(Number), width: clubLogo.width, height: clubLogo.height, behind: clubLogo.behind })
    .from(clubLogo).where(eq(clubLogo.id, ONE));
  return row ?? null;
}

/**
 * Saves the picture sent as the club's logo, in place of any before it: at most LOGO_MAX_BYTES, a JPEG or PNG by its
 * bytes that reads through to its end, its header stating at most LOGO_MAX_SIDE a side, with its camera data taken out.
 * The browser has already made it smaller, so a header past the limit is not a picture the page sent.
 */
export async function saveLogo(sent: Uint8Array, behind: LogoBehind, op: Op): Promise<Result> {
  const refuse = (error: string) => ({ ok: false as const, errors: [error] });
  if (sent.byteLength === 0) return refuse(CHOOSE_A_PICTURE);
  if (sent.byteLength > LOGO_MAX_BYTES) return refuse(PICTURE_TOO_BIG);
  const kept = strippedPicture(sent);
  const size = kept && pictureSize(kept.type, kept.bytes);
  if (!kept || !size || size.width > LOGO_MAX_SIDE || size.height > LOGO_MAX_SIDE) return refuse(NOT_A_PICTURE);
  const values = { type: kept.type, bytes: Buffer.from(kept.bytes), version: createHash("sha256").update(kept.bytes).digest("hex").slice(0, 16), ...size, behind, updatedAt: new Date() };
  return db.transaction(async (tx) => {
    const before = await auditedNow(tx);
    await tx.insert(clubLogo).values({ id: ONE, ...values }).onConflictDoUpdate({ target: clubLogo.id, set: values });
    await writeAudit({ actor: op.actor, action: "settings.club.logo.save", permission: PERMISSION, targetType: "club_logo", targetId: ONE, ip: op.ip,
      before, after: { type: kept.type, size: kept.bytes.byteLength, ...size, behind } }, tx);
    return { ok: true as const, message: LOGO_SAVED };
  });
}

/** Changes only what is behind the saved logo, with no new upload. Nothing changed writes nothing. */
export async function saveLogoBehind(behind: LogoBehind, op: Op): Promise<Result> {
  return db.transaction(async (tx) => {
    const before = await auditedNow(tx);
    if (!before) return { ok: false as const, errors: [CHOOSE_A_PICTURE] };
    if (before.behind !== behind) {
      await tx.update(clubLogo).set({ behind, updatedAt: new Date() }).where(eq(clubLogo.id, ONE));
      await writeAudit({ actor: op.actor, action: "settings.club.logo.save", permission: PERMISSION, targetType: "club_logo", targetId: ONE, ip: op.ip, before, after: { ...before, behind } }, tx);
    }
    return { ok: true as const, message: LOGO_SAVED };
  });
}

/** Removes the logo: the short name shows again. One already gone is the same answer, with nothing written. */
export async function removeLogo(op: Op): Promise<Result> {
  return db.transaction(async (tx) => {
    const before = await auditedNow(tx);
    if (before) {
      await tx.delete(clubLogo).where(eq(clubLogo.id, ONE));
      await writeAudit({ actor: op.actor, action: "settings.club.logo.remove", permission: PERMISSION, targetType: "club_logo", targetId: ONE, ip: op.ip, before, after: null }, tx);
    }
    return { ok: true as const, message: LOGO_REMOVED };
  });
}
