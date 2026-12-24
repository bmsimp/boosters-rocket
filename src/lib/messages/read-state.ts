/**
 * The one rule for whether a message is still new to a parent, which their list, Home's card and the club's own Opened
 * count (./readers.ts) all ask: they haven't opened it, or an edit emailed as an update was saved after the version they
 * read. A quiet edit leaves a read message read. Pure.
 */
export const stillNew = (readN: number | null, lastEmailedEdit: number | null | undefined): boolean => readN === null || readN < (lastEmailedEdit ?? 0);
