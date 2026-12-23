// Club files' own limits and words (docs/superpowers/specs/2026-12-22-club-files-design.md, section 4), which the
// server and the staff page's forms both read. Pure: no database.
import { groupsWords } from "@/lib/groups/words";
import { fileSizeWords } from "./types";

/** At most this many bytes in one club file (10 MB); the schema's check holds the same number. */
export const CLUB_FILE_MAX_BYTES = 10 * 1024 * 1024;
/** At most this many club files. */
export const CLUB_FILES_MAX = 30;
/** At most this many bytes in every club file together (100 MB): every backup kept holds a copy of each. */
export const CLUB_FILES_TOTAL_BYTES = 100 * 1024 * 1024;
/** A name families see is one line of at most this many characters (`club_file_name_length`). */
export const CLUB_FILE_NAME_MAX = 120;

export const CHOOSE_A_FILE = "Choose a file first.";
export const NAME_IT = "Type the name families will see.";
export const NAME_TOO_LONG = `Keep the name to ${CLUB_FILE_NAME_MAX} characters.`;
export const TOO_MANY_FILES = `The club already has ${CLUB_FILES_MAX} files. Remove one first.`;
export const TOO_MUCH_IN_ALL = "This would take the club's files over 100 MB. Remove one first.";
export const FILE_CHANGED = "Someone changed this file since you opened the page. Reload it and try again.";
export const FILE_GONE = "That file isn't there any more. Reload the page.";

/** A group ticked that can't be chosen any more: the inactive ones by name, or none when one is gone. The form keeps the rest. */
export const groupsGoneWords = (inactive: readonly string[]): string => (inactive.length === 0
  ? "One of the groups ticked isn't there any more. Untick it, then add this file again."
  : `${groupsWords(inactive.map((name) => ({ name, active: true })))} ${inactive.length === 1 ? "is inactive now. Untick it" : "are inactive now. Untick them"}, then add this file again.`);

/** A typed name as it is kept: one line, no control characters, no space at its ends. */
export const tidyName = (raw: string): string => raw.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();

/** The name a file starts with in the form: the file's own, without its ending. */
export function startingName(fileName: string): string {
  const bare = tidyName(fileName).replace(/\.[A-Za-z0-9]{1,5}$/, "").trim();
  return [...bare].slice(0, CLUB_FILE_NAME_MAX).join("").trim();
}

/** "Using 34 MB of 100 MB." */
export const usingWords = (bytes: number): string => `Using ${fileSizeWords(bytes).replace(".0 MB", " MB")} of 100 MB.`;
