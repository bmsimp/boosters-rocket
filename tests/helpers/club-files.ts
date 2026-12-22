import { db } from "@/lib/db/client";
import { clubFile } from "@/lib/db/schema";
import type { FileType } from "@/lib/files/types";
import { PDF } from "./message-files";

/**
 * A club file as staff add one (src/lib/files/club-staff.ts writes the same row): a PDF unless told. `size` may say more
 * than the bytes hold, so a test of the total needn't store 100 MB. Returns its id.
 */
export async function seedClubFile(o: { name: string; addedBy: string; type?: FileType; bytes?: Uint8Array; size?: number; position?: number; addedAt?: Date; replacedAt?: Date }): Promise<string> {
  const bytes = o.bytes ?? PDF;
  const [f] = await db.insert(clubFile).values({ name: o.name, type: o.type ?? "pdf", size: o.size ?? bytes.byteLength, bytes: Buffer.from(bytes), position: o.position ?? 1, addedBy: o.addedBy,
    ...(o.addedAt ? { addedAt: o.addedAt } : {}), ...(o.replacedAt ? { replacedAt: o.replacedAt, replacedBy: o.addedBy } : {}) }).returning({ id: clubFile.id });
  return f!.id;
}
