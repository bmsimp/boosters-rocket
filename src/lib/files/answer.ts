import { FILE_MIME, fixedFileName, isPicture, type FileType } from "./types";

/**
 * A club file's answer, for the parent and the staff route alike: the type read from its bytes when it was kept, a
 * picture inline and anything else `attachment.<ext>`, so nothing staff typed reaches a header; never cached.
 */
export const fileAnswer = (f: { type: FileType; bytes: Uint8Array }): Response => new Response(new Uint8Array(f.bytes), { status: 200, headers: {
  "content-type": FILE_MIME[f.type],
  "content-disposition": `${isPicture(f.type) ? "inline" : "attachment"}; filename="${fixedFileName(f.type)}"`,
  "content-length": String(f.bytes.byteLength),
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} });

/** The one 404 for anything that isn't there for whoever asks: the same words and status whatever the reason. */
export const noSuchFile = (): Response =>
  new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
