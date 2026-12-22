import { checkFile, type FileCheck } from "../files/check";
import { MESSAGE_FILE_MAX_BYTES } from "./file-types";

// What an uploaded file is, and the name kept of it, are the shared rules of src/lib/files/check.ts; the limit is a message's own.
export { fileTypeOf, keptName, type FileCheck } from "../files/check";

/** Whether an upload may be kept in a message: at most MESSAGE_FILE_MAX_BYTES, of an allowed type by its bytes. */
export const checkUpload = (rawName: string, bytes: Uint8Array): FileCheck => checkFile(rawName, bytes, MESSAGE_FILE_MAX_BYTES);
