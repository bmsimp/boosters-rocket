/** The club message scripts/seed-e2e.ts seeds, posted by the seeded Admin: a fixed id, so the specs can open it. */
export const E2E_MESSAGE = {
  id: "7c1d2f0e-5e2e-4000-8000-00000000e2f0",
  /** The seeded Admin's own id (staff_user), fixed so a parent can open the poster's profile, /messages/from/<id>. */
  posterId: "7c1d2f0e-5e2e-4000-8000-00000000e2a0",
  title: "Spring practice schedule",
};

/** A message for everyone the seeded Admin scheduled, months ahead of any run: staff open its pages, and no parent page shows it. */
export const E2E_SCHEDULED = { id: "7c1d2f0e-5e2e-4000-8000-00000000e2f8", title: "Kazoo parade lineup", text: "Kazoo players meet by the flagpole." };

/**
 * A message to the Rivera family alone (issue #277), whose guardian is not Zelda: she must meet none of it anywhere
 * (OTHER_FAMILIES in tests/e2e/parent-session.spec.ts). A fixed id, so a spec can ask for it by its address.
 */
export const E2E_OTHER_FAMILY_MESSAGE = { id: "7c1d2f0e-5e2e-4000-8000-00000000e2f7", title: "Marimba deposit refunded", text: "The marimba deposit went back to your card." };
