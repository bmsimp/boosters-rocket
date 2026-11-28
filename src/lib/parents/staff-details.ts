// The words a staff member reads on saving a person's or a family's phone and mailing address (stage 3's slice 11c),
// and how long a change saved first is held for its at-once try: the core's, read by the staff pages and by the books'
// plugin (src/plugins/quickbooks/writes/writes.ts, which re-exports them).

/**
 * How long a change saved first is held for the try its saver makes at once after the commit, before the worker may
 * take it (queueSaved(), and a staff member's change of a guardian's details since stage 3's slice 11c: QueueAs).
 */
export const SAVED_LEASE_MS = 60_000;

/** What a staff member's save is answered with beside what became of each record (contactSavedWords()). */
export const STAFF_DETAILS_COPY = {
  savedPerson: "Saved. These are their phone and mailing address in the portal now.",
  savedFamily: "Saved. These are the family's phone and mailing address in the portal now, for every guardian of the family.",
  unchanged: "Those are the details the portal holds already, so nothing was changed.",
  changed: "These details changed while you were editing (the parent, or someone else here, saved them meanwhile), so nothing was saved. Here they are as they stand now: make your change again if it is still needed.",
  whoseChanged: "Whose details these are changed while you were editing (the club's membership shape was saved: in books with parents of their own they are each person's, otherwise each family's), so nothing was saved. Reload the page.",
} as const;
