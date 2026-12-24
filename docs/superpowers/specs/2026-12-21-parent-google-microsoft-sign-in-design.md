# Parents sign in with Google or Microsoft — design

**Status:** approved by the owner on 2026-12-21, with the recommended answer to each question of section 11. Every
slice is built: slice 1 (2026-12-22, issue #311), slice 2 (2026-12-23, issue #406), slice 3 (2026-12-23, issue #423),
with the switch that lets a club turn each provider on, and slice 4 (2026-12-23, issue #443). The mocks are
`design/mocks/sign-in-options/index.html` (open it from a checkout), screens 1 to 4, and, for slice 1's settings pages,
`design/mocks/parent-sign-in-settings/index.html`.
**Asked for by:** the owner, 2026-12-21 (#263; the research is #260). Texted codes were left out the same day. Apple
isn't possible: it asks a web service for an app in its App Store first.
**Overrides, as each slice ships:** in `2026-11-18-app-owned-families-design.md`, section 6 ("Signing in") where it
lists the ways in, and section 10's line on Google, Apple and Microsoft accounts. Everything else there stands, and so
do the rules of `docs/agents/sign-in.md` that this spec doesn't name.

Words used here. An **outside account** is a parent's Google or Microsoft account. It is **connected** once the portal
has recorded that it belongs to a person. A **factor** is a passkey or an authenticator app.

## 1. The rule

**An outside account takes the place of the password. It never takes the place of a passkey or an authenticator app.**

| The parent has | Standard | Strict |
| --- | --- | --- |
| A connected account, no factor | Signed in, with no emailed code (question 1) | Led to `/one-more-step` to add a factor, as after a password |
| A connected account and a factor | Asked for the factor on a new device, as after a password | Asked for the factor every time, as after a password |

Why no emailed code: Google and Microsoft do their own checks on a new device, which is how staff sign in today. For a
parent whose address is a Gmail one, the code would go to the same Google account that just signed them in.

At Strict that one press leads to adding a factor, exactly as a password alone does today (the owner's Strict choices of
2026-11-21). It is the one place it does: see "It never opens the 10-minute window" in section 5.

It never makes a person, a guardian or a family. Only staff add guardians.

## 2. How an account is connected

There are three ways, and each proves the person first.

1. **From the set-up link.** The welcome's page offers "Continue with Google" and "Continue with Microsoft" beside
   choosing a password. The link proves the person, so the account's address doesn't matter. The link is spent when the
   account is connected, never when the page or the button is pressed.
2. **From Sign-in settings,** by a parent who proved it's them in the last 10 minutes, as for a passkey. The
   account's address doesn't matter here either.
3. **By address, at the first press on the sign-in page.** Only for Google, only at Standard, and only when Google
   answers for the address itself: a Gmail address, or a Google Workspace one (`email_verified` and `hd`). It must be
   exactly the person's sign-in address. That person's mailbox could already reset their password at Standard, so this
   opens nothing new. It is off at Strict.

Never by address for Microsoft: its documentation says the email in its token "isn't guaranteed to be correct" and must
never decide access. Nor for a Google account made with some other provider's address: Google says that address may have
changed hands since.

After that the account is found by its own fixed id alone (Google's `sub`; Microsoft's `tid` and `oid` together), never
by its email. A parent may connect one Google and one Microsoft account. An account belongs to one person at most.

Each new connection sends that person an email: "A Google account can now sign in to {Club name} as you. If you didn't
do this, tell the club." It joins the Sign-in group of the email templates.

## 3. What parents see

- **The sign-in page.** Under the form, "Sign in with Google" and "Sign in with Microsoft", then the passkey button.
  Only what the club has turned on is drawn. Each company's own logo and button rules are followed.
- **One refusal,** whatever the reason (not connected, blocked, no family, sign-ins off, the account is another
  person's): "We couldn't sign you in with that account. Use your email and password, or set up a password below." It
  stands above the whole sign-in form, with the existing **Set up or reset my password** button. The reason goes only in
  the audit row. Pressing Cancel at Google or Microsoft says "You're not signed in yet. You can try again."
- **The page's first line,** when either is on: "Sign in with your email and password, or an account you've connected. On
  a new device, we may ask for one more thing to be sure it's you."
- **The set-up page.** "Continue with Google" and "Continue with Microsoft", then "Or choose a password" as a heading of
  its own.
- **Sign-in settings.** A card "Google and Microsoft" with a line for each: **Connect Google**, or "Connected since
  December 21, 2026 (sam@example.com)" with **Disconnect Google**. The address shown is what the account said when it was
  connected, as a label only. The buttons are drawn only in the 10 minutes after proving it's them; before that the card
  asks for that, as the passkeys' card does. A parent with no password sees **Email me a link to choose a password**
  in their place, as today.
- **Disconnecting** a person's only way in is refused: "Choose a password first, so you can still sign in."

## 4. What staff see

- **Settings, Integrations:** two rows, Google for parents and Microsoft for parents, apart from staff sign-in. Each has
  the steps to register the app, its values, a check, and an on and off switch. `Settings.SignIn.ReadWrite`, Admin only.
  The switch comes with slice 3, whose buttons it turns on (the owner's answer of 2026-12-22); until then a saved app
  reads Off.
- **They are apps of their own, never the staff ones.** The staff Microsoft app admits only the club's own directory,
  and a staff Google app may be limited to the club's own Workspace. Parents need apps that take anyone.
  The portal proves itself to Google with the app's client secret, and to Microsoft with a certificate it makes itself,
  as for staff (the owner's answer of 2026-12-22).
- **What the club needs:** a free Google Cloud project, or a Microsoft directory to register the app in. Google asks a
  published app for a home page and a privacy policy address; the portal has no privacy page, so the club gives its own. A
  club with none leaves Google off (question 5).
- **A parent's page** says whether a Google or Microsoft account is connected, never its address.

## 5. What ends it

| What happens | The connected account |
| --- | --- |
| Sign out everywhere, a password change or reset | Every session ends; the connection stays, as a passkey does |
| A block | Nothing gets in; the connection stays for an unblock |
| The sign-in email changes (by the parent or staff) | Disconnected, and an email of its own to the new address says so (the owner's answer of 2026-12-23): the old address may no longer be theirs |
| An Admin's reset of the sign-in | Disconnected |
| The club turns the provider off | It signs nobody in; connections and sessions stay. The confirm says how many people have no other way in: "4 parents use only this. They'll need to set up a password." At Strict it adds "Send each of them a new welcome email." |
| The club switches to Strict | Kept; people with no factor are signed out, as today |

**Nobody is left with no way in.** A parent whose only way in was the account, and has lost it by one of these, has no
password, so a set-up link works for them. At Standard they ask for it themselves with **Set up or reset my password**.
At Strict the club sends it with **Resend welcome email**, as for any parent who hasn't set up, and the parent's page
lists them as "Hasn't chosen a password yet".

**It never opens the 10-minute window** in which sign-in settings can be changed. A phone left unlocked can pass through
Google with one tap, so that press proves too little to add a passkey. A parent with no password is offered the link to
choose one, as today. So the passkey offer on Home isn't shown after an outside account's sign-in either.

## 6. How it is built

- **Core, not a plugin.** No new dependency: the installed Better Auth holds both providers' code.
- **The one finish.** Better Auth's own `/sign-in/social` and `/link-social` stay off, since they would make a session
  outside `finishParentSignin()`. The parent code plugin gains a start and a return endpoint for each provider, and uses
  the library's provider objects for the address, the code exchange and the token check. The finish gets a new proof
  naming the connection's row, and `signinStands()` reads that row again under the person's lock, with "Sign out
  everywhere" as it does for a passkey.
- **The pending step** today holds the password's row. It must hold the connection's instead for these sign-ins, so that
  the factor step works the same.
- **The round trip.** A signed cookie, 10 minutes, holds the state, the nonce, the PKCE verifier, the reason (sign in,
  set up or connect), the session or link it is for, and `next`, read through `safeReturnPath()`. It works once. A
  return with no such cookie is the one refusal.
- **Scopes** are `openid`, `email` and `profile` only. The library asks Microsoft for `User.Read` and `offline_access`
  as well, which are switched off. No token is kept.
- **Table** `parent_connected_account`: the person, the provider, the account's id, the address it showed, how it was
  connected, when, and last used. Unique by provider and id, and by person and provider. The club's values are two more
  keys of `auth_provider`.
- **Limits.** The same limits per IP address as the passkey check, for the start and the return.
- **Audit:** `parent.account.connected` (provider and how, never the address or the id), `parent.account.disconnected`,
  `signin.refused` with its reason, and the settings' own rows.
- **Two people, one browser.** The account chooser is always shown (`select_account`), so a shared computer never signs
  in as whoever was there last.

**It must never:** make a person or a family; join by an unproved address; say whether an address or an account is known;
let a connection skip a factor; or give the browser a token.

## 7. Slices

1. **The club's settings.** The two providers' keys, their steps and the check. Nothing on the parent side. Built.
2. **Connect in Sign-in settings.** The round trip, the table, the email, disconnecting, and
   everything in section 5 but its row on turning a provider off, which came with slice 3's switch. Built.
3. **Sign in.** The buttons, the club's switch for each provider with its audit rows, the finish's new proof, the factor
   step, Strict. Built.
4. **First-time ways.** The set-up page's buttons and the Google match by address.

Slice 1 brings a mock of the two settings pages before its code. Each slice lists its changed words, old and new. Each
has its tests; slices 2 to 4 get a security review. A stand-in provider answers in tests, as
`staff-signin-state.test.ts` has for staff. `docs/agents/sign-in.md`, `docs/conformance.md`, `PRODUCT.md` and the runbooks
change with the slice that makes them untrue.

## 8. To check on real phones

- The round trip inside the installed app on an iPhone: that it comes back to the app, with its cookie.
- The same on Android, where a staff return once opened in the other of Chrome and the installed app (#200).
- Google refuses sign-in inside another app's built-in browser. What a parent sees when they open the portal from one.

## 9. Risks

- **One more way in to protect.** A stolen Google account becomes a way in for a parent with no factor. The email about
  each new connection and the factor rule limit it.
- **Parents who press the wrong button.** Someone whose Google address isn't the one the club has gets the refusal. Its
  words say what to do.
- **A club's app breaks or expires.** Its parents need the password again. Health says when a saved value expires.

## 10. Considered and left out

- **One shared Google app through Boosters Rocket Connect,** so a club registers nothing. Every club's parent sign-ins
  would then pass through one service, which would learn who signs in and could stop them all by failing. Clubs that
  don't register an app lose nothing they have today. The owner agreed (question 5).
- **Asking Google whether a second step was used** (its `amr` claim). It must be switched on in Google's settings, and a
  club would have one more thing to get wrong. A factor of the portal's own is surer.

## 11. The owner's answers (2026-12-21: each as recommended)

| # | Question | Answer |
| --- | --- | --- |
| 1 | At Standard, does a parent with no factor also get an emailed code after Google on a new device? | No, as in section 1 |
| 2 | May a Gmail address connect by itself at the first press (section 2, way 3)? | Yes, at Standard only. Without it, every parent connects from the set-up link or Sign-in settings |
| 3 | Does a change of sign-in email disconnect the account? | Yes |
| 4 | Google and Microsoft in one release, or Google first? | Together: most of the work is shared |
| 5 | Does each club register its own app, or do they share one through Boosters Rocket Connect? | Its own. Sharing is less work for a club, but one service would see every sign-in and could stop them all |
