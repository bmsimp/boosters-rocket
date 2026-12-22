/**
 * The portal's own address is set by whoever installs it (APP_URL, src/env.ts): no host name is written into the code.
 * Sign-in, the links in emails, the QuickBooks return address and the installed app are all built on it, so a portal
 * that people reach under one address while it believes another sends them to the wrong place. These two functions
 * compare the two; the comparing is done in the browser (src/app/components/address-check.tsx), the only place that
 * knows which address was really typed.
 */

/**
 * What a change of the address does to passkeys, for whoever is about to choose it (setup and Health, after the
 * address). deploy/.env.example and docs/runbooks/first-install.md say it word for word (tests/unit/runbooks.test.ts).
 * It says "passkeys" alone: staff passkeys (issue #272, not built yet) will end the same way as parents'.
 */
export const ADDRESS_FOR_GOOD = "Choose it for good: passkeys work only at this address, so changing it stops every one already made.";
/** The same, at the end of the warning that tells someone to change the address. */
export const ADDRESS_CHANGE_PASSKEYS = "Any passkeys already made stop working when you do.";

/** An address as scheme, host and port ("https://portal.yourclub.org"), or null when it isn't an http or https address. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch { return null; }
}

/** True when the browser reached the portal at the address the portal believes it has. */
export function sameAddress(appUrl: string, browserOrigin: string): boolean {
  const believed = originOf(appUrl), reached = originOf(browserOrigin);
  return believed !== null && believed === reached;
}
