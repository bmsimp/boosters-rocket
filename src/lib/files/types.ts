/**
 * The kinds of file staff may give families, in a club message or on Club files, read from the file's bytes, never from
 * its name or the browser's word. Pure, with no database import: the schema and the upload rules both read it. What each
 * area allows in size and number is its own (src/lib/messages/file-types.ts, ./club-rules.ts).
 */
export const FILE_TYPES = ["jpeg", "png", "gif", "webp", "pdf", "docx", "doc", "xlsx", "xls", "pptx", "ppt"] as const;
export type FileType = (typeof FILE_TYPES)[number];

/** The pictures, which are sent inline; every other type is sent as an attachment. */
export const PICTURE_TYPES: readonly FileType[] = ["jpeg", "png", "gif", "webp"];
export const isPicture = (t: FileType): boolean => PICTURE_TYPES.includes(t);

/** The MIME type a file route sends for each type: built from the stored type, never from anything staff typed. */
export const FILE_MIME: Readonly<Record<FileType, string>> = {
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ppt: "application/vnd.ms-powerpoint",
};

/** The fixed name a file route sends: `attachment.<ext>`, so nothing typed by staff reaches a header. */
export const fixedFileName = (t: FileType): string => `attachment.${t === "jpeg" ? "jpg" : t}`;

/** A file's kind in words, for the list of files on a page. */
export const FILE_WORDS: Readonly<Record<FileType, string>> = {
  jpeg: "Picture", png: "Picture", gif: "Picture", webp: "Picture", pdf: "PDF",
  docx: "Word", doc: "Word", xlsx: "Excel", xls: "Excel", pptx: "PowerPoint", ppt: "PowerPoint",
};

/** A size in words: "820 KB", "2.4 MB". */
export function fileSizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What a file field offers to choose: a help to the person choosing, never a check. */
export const PICTURE_ACCEPT = "image/jpeg,image/png,image/gif,image/webp";
export const FILE_ACCEPT = `${PICTURE_ACCEPT},application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx`;
