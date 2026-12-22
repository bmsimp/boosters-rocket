// A club message's own limits on its files (spec section 7), and the shared kinds of file (src/lib/files/types.ts) by the
// names messages know them by. Pure, with no database import: the browser's form reads it too.
export {
  FILE_TYPES as MESSAGE_FILE_TYPES, FILE_MIME as MESSAGE_FILE_MIME, FILE_WORDS as MESSAGE_FILE_WORDS,
  PICTURE_TYPES, isPicture, fixedFileName, fileSizeWords, type FileType as MessageFileType,
} from "../files/types";

/** At most this many bytes in one file of a message (10 MB); the schema's check holds the same number. */
export const MESSAGE_FILE_MAX_BYTES = 10 * 1024 * 1024;
/** At most this many files in one version of a message, its pictures in the body included. */
export const MESSAGE_FILES_MAX = 10;
/** The most one staff member may hold at once, in files uploaded and not yet posted, across every form of theirs: 100 MB. */
export const MESSAGE_HELD_MAX_BYTES = 100 * 1024 * 1024;
