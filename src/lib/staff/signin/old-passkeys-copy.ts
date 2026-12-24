// The words for staff passkeys and the portal's address: Health's Staff sign-in line, its address box, and a person's row
// on Settings, Staff. Pure: it imports nothing, so the report, the page and the row (a client component) read it. "Web
// address", never "address" alone: on a row it stands under the person's email address.

/** Health's note: how many staff passkeys stopped working, whose, and where the ones with nothing else are shown. It doesn't say to reset them: a row may say a backup code still works. */
function health(passkeys: number, people: number, lockedOut: number): string {
  const made = `${people === 1 ? "1 person has" : `${people} people have`} ${passkeys === 1 ? "1 staff passkey" : `${passkeys} staff passkeys`} made at another web address, so ${passkeys === 1 ? "it doesn't" : "they don't"} work now.`;
  if (lockedOut === 0) return `${made} ${people === 1 ? "They have another way in." : "Each of them has another way in."}`;
  const who = people === 1 ? "They have no other way in." : lockedOut === people ? "None of them has another way in." : lockedOut === 1 ? "1 of them has no other way in." : `${lockedOut} of them have no other way in.`;
  return `${made} ${who} Settings, Staff shows who.`;
}

const made = (passkeys: number) => (passkeys === 1 ? "passkey was made at another web address" : "passkeys were made at another web address");

export const STAFF_OLD_PASSKEYS_COPY = {
  health,
  /** Health's address box: whom a change would lock out. An Admin can't reset their own sign-in; the runbook says what one does. */
  address: (n: number) => (n === 1
    ? "If you change this address, 1 staff member will be locked out, because they have only a passkey. Before you do, reset their sign-in in Settings, Staff, and have them choose a password."
    : `If you change this address, ${n} staff members will be locked out, because they have only a passkey. Before you do, reset each one's sign-in in Settings, Staff, and have them choose a password.`),
  /** A person's row, when no passkey of theirs works now: the status and why, with nothing else to get in by. */
  rowStatus: "Can't sign in now",
  rowLockedOut: (passkeys: number) => `Their ${made(passkeys)}, so ${passkeys === 1 ? "it doesn't" : "they don't"} work.`,
  /** The same for somebody whose password stands beside an app this server can't open: a backup code is good. */
  rowCodeOnly: (passkeys: number) => `Their ${made(passkeys)}, and this server can't read their authenticator app. If they have a backup code left, it still works.`,
  /** And beside a password that works. */
  rowOld: (passkeys: number) => `Their ${made(passkeys)} and ${passkeys === 1 ? "doesn't" : "don't"} work now.`,
} as const;
