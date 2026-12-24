// The words for staff passkeys and the portal's address: Health's Staff sign-in line, its address box, and a person's row
// on Settings, Staff. Pure: it imports nothing, so the report, the page and the row (a client component) read it.

/** Health's note: how many staff passkeys stopped working, whose, and what to do for those with nothing else. */
function health(passkeys: number, people: number, lockedOut: number): string {
  const made = `${people === 1 ? "1 person has" : `${people} people have`} ${passkeys === 1 ? "1 staff passkey" : `${passkeys} staff passkeys`} made at another address, so ${passkeys === 1 ? "it doesn't" : "they don't"} work now.`;
  if (lockedOut === 0) return `${made} ${people === 1 ? "They have another way in." : "Each of them has another way in."}`;
  const who = people === 1 ? "They have no other way in." : lockedOut === people ? "None of them has another way in." : lockedOut === 1 ? "1 of them has no other way in." : `${lockedOut} of them have no other way in.`;
  return `${made} ${who} Reset ${lockedOut === 1 ? "their" : "each one's"} sign-in in Settings, Staff.`;
}

export const STAFF_OLD_PASSKEYS_COPY = {
  health,
  /** Health's address box: whom a change would lock out. */
  address: (n: number) => (n === 1
    ? "1 staff member has only a passkey made at this address, so changing it would lock them out. Give them another way in first: reset their sign-in in Settings, Staff, and have them choose a password. If it's you, another Admin has to do it."
    : `${n} staff members have only a passkey made at this address, so changing it would lock them out. Give each of them another way in first: reset their sign-in in Settings, Staff, and have them choose a password. If you're one of them, another Admin has to reset yours.`),
  /** A person's row, when no passkey of theirs works now: with nothing else, and beside a password that still works. */
  rowLockedOut: (passkeys: number) => `Can't sign in now. Their ${passkeys === 1 ? "passkey was made at another address, so it doesn't" : "passkeys were made at another address, so they don't"} work.`,
  /** The same for somebody whose password stands beside an app this server can't open: a backup code still works. */
  rowCodeOnly: (passkeys: number) => `Can't sign in now without a backup code. Their ${passkeys === 1 ? "passkey was" : "passkeys were"} made at another address, and this server can't read their authenticator app.`,
  rowOld: (passkeys: number) => `Their ${passkeys === 1 ? "passkey was made at another address and doesn't" : "passkeys were made at another address and don't"} work now.`,
} as const;
