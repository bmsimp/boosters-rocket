# Staff sign in with a passkey, or a password and an authenticator app — design

**Status:** approved by the owner on 2026-12-21, with the recommended answer to each question of section 11. Every
slice is built (issues #312, #405, #424, #442, #452 and #454: `docs/agents/sign-in.md`, "Staff portal sign-in"): a new
club starts with it on, and an Admin of any other may turn it on. One thing differs from section 2: only a password
comes with backup codes, since a code only follows a password (#405). The mock is
`design/mocks/sign-in-options/index.html` (open it from a checkout), screens 5 to 13.
**Asked for by:** the owner, 2026-12-21 (#272; the research is #260).
**Overrides, as each slice ships:** the staff door in the v1 spec's section 5.1 and 5.3; steps "Staff sign-in" and
"First Admin" in `2026-11-08-first-run-setup-design.md`; and in `2026-11-18-app-owned-families-design.md`, "What stays:
staff sign-in with Microsoft or Google" (section 6) and section 10's line on staff.

Words used here. **Portal sign-in** is the new way: a passkey, or a password and an authenticator app, kept by the
portal. An **outside account** is a Microsoft or Google one, which staff use today.

## 1. The rules

1. **Two steps, always.** A passkey signs in alone, because it needs the device and its face, fingerprint or PIN. A
   password always needs the authenticator app's code, or a backup code.
2. **No emailed code, ever,** and no remembered device. A staff account can reach every family. A session still lasts
   12 hours, so a person with a password enters both steps about once a day; a passkey is one tap.
3. **One person, one kind of sign-in.** A staff member uses an outside account or portal sign-in, not both. An Admin's
   reset lets them change (question 1).
4. **The two doors stay apart.** Staff passkeys, passwords and links are in the staff tables. A parent's never opens the
   staff side, even for a board member who is also a parent.
5. **A club can always get in.** The last working way in can't be turned off.

Microsoft and Google stay exactly as they are for clubs that use them.

## 2. Adding a staff member

- **Add someone** in Settings, Staff: name, email and roles, as today. A club with both kinds is asked **How will they
  sign in?**: "With Google" (or Microsoft, or either, as the club has), or "With a passkey or a password". The first adds
  them as today. The second's button is **Add and email a set-up link**, and the person gets "Set up your staff sign-in".
  A club with one kind isn't asked.
- **The link** works once, for 3 days, and only while the person has no sign-in. Signing in with Microsoft or Google,
  which a person not yet set up may still do, ends it. **Email a new link** is on their row until they have set up.
- **The link's page** has one clear choice first: **Add a passkey**. Under it, **Use a password instead**, which takes
  the password and then sets up the authenticator app. Nothing is saved until both are done.
- **Backup codes** are shown once at the end of either way, and the person ticks that they saved them, as at Strict.
- The page names nobody and opening it changes nothing, since mail scanners open links too.

## 3. Signing in

- **Staff sign in** shows Microsoft and Google when the club has them, the first of them as the main button, as today; then
  **Sign in with a passkey**, then the email and password. In a club with portal sign-in alone the passkey is the main
  button.
- After the right password, the next step asks for the app's code or a backup code. Only then is anyone signed in.
- **One refusal** for every reason at each step, with the password step's words the same whether or not the address is
  staff. Tries are limited as at the parents' door: 5 wrong ones in 15 minutes for an address and for a second step, and
  a high count per IP address.
- **The words.** A password: "That email and password didn't work. Check both and try again." A code: "That code didn't
  work. Try the newest one, or a backup code." A passkey: "That passkey didn't work here. Try another way to sign in."
- **Always there,** under the form and on the code step: "Lost your phone or passkey? Ask an Admin to reset your sign-in."
- **Reset my password** mails a reset link, with one answer for every address. It changes the password only: signing in
  still needs the app, so a mailbox alone never opens a staff account. Someone with a passkey and no password gets no
  link; the page tells everyone "If you use a passkey, ask an Admin to reset your sign-in."

## 4. Your account

Every staff member's own page, `/staff/account`, gets **How you sign in**:
- with an outside account: "You sign in with Google." and nothing to change;
- with portal sign-in: their passkeys (each with a name, added and last used, **Remove this passkey**), **Add a passkey**, **Change my
  password**, the authenticator app, **Make new backup codes**, and **Sign out everywhere**.

A change needs a sign-in in the last 10 minutes, or the passkey or both steps again. The last way in can't be removed.

## 5. When someone loses everything

- **An Admin resets it.** On the person's row in Settings, Staff: **Reset sign-in**, in a confirm with a reason for staff
  and a box: "I called them back on a number the club already has." It ends their sessions, removes their passkeys,
  password, app and codes, or lets go of their outside account, and emails a new set-up link.
- The other Admins see it on the staff home for 7 days, as with a parent's reset. An Admin can't reset their own.
- **The only Admin is locked out.** Today's answer stays: a command on the server reopens setup. Its last step now
  offers **Get an Admin back in**: they enter an Admin's email and, if it is one, set up a new sign-in on that page. The
  setup code already proves they control the server, so it works when mail doesn't.
- Settings, Staff says "Add a second Admin, so one of you can always let the other back in." while there is only one.

## 6. Setting up a new club

Today a new club must register an app with Microsoft or Google before anyone can sign in. With this:

1. **Step 2, staff sign-in** starts with portal sign-in on and **Next: outgoing mail** ready to press. Microsoft and
   Google are below it: "Add these if your board already uses them. You can do it later in Settings."
2. **Step 3, outgoing mail** is unchanged. Sending through Microsoft 365 still needs the Microsoft app; SMTP doesn't.
3. **Step 5, first Admin** takes the name and email, then **Set up my sign-in**, on that page: the setup code already
   proves they control the server, so there is no email to wait for or mistype. It adds the passkey, or the password and
   app, shows the backup codes and finishes setup. The email can be corrected until then. Signing in with Microsoft or
   Google there works as before.

## 7. The club's switch

Settings, Integrations, Staff sign-in gets a third card, **Portal sign-in**, with **Turn on
portal sign-in** or **Turn off portal sign-in** (`Settings.SignIn.ReadWrite`, Admin only).

- **A club that exists already starts with it off.** A new way in to everything never appears by itself. A new club
  starts with it on.
- **Turning it off** says who it affects first: "3 people sign in this way. They'll be signed out, and will
  need a Microsoft or Google account with the same email." It removes what they set up, so each can sign in with Microsoft
  or Google at once, with no reset. Turning it on again means sending new set-up links.
- **Refused** when no active Admin could still get in: turning this off, or removing Microsoft or Google. Today's check
  that another provider is saved grows into that.

## 8. How it is built

- **Core, not a plugin,** and no new dependency: `@better-auth/passkey` is already here for parents. The staff instance
  gets it too, with its own table and its own paths.
- **What is shared.** The parents' code is written around a parent's id. The pure parts are used as they are: the
  password rule, the breach check, the app's code matching (`totp.ts`), backup codes' making, and the rate limiter. The
  rest is written again for staff, in `src/lib/staff/signin/`, not made general: a mistake in shared code would open
  both doors.
- **One finish for staff,** as parents have. It alone makes a portal sign-in's session, after reading again that the
  person is active, the switch is on and what they proved still stands. The staff instance refuses any other session
  except one from Microsoft's or Google's own return. A tripwire test beside `one-way-in.test.ts` holds it.
- **Tables:** `staff_auth_passkey`, `staff_authenticator`, `staff_backup_code`, `staff_signin_token`, and the password as
  a `credential` row of `staff_auth_account`. Secrets are sealed and codes and links hashed as the parents' are.
- **The same address for both doors.** A passkey belongs to the portal's address, so a board member who is also a parent
  sees two entries in the browser's list. The staff one is saved as "{Name} (staff)" so they can be told apart. Picking
  the wrong one is refused in words: "That passkey didn't work here."
- **Changing the portal's address** ends staff passkeys as it does parents'. Setup's warning says so, and Health counts
  them.
- **Pages before sign-in** go under `src/app/staff/sign-in/`: the set-up link, the reset link and the request. They
  follow the "before sign-in" checklist in `AGENTS.md`, which today names only `src/app/sign-in/`: the slice that adds
  the first one adds the folder, its one actions file and its tests to that rule.
- **Mail:** "Set up your staff sign-in", "Reset your staff password" and "Your staff sign-in was reset", in the Sign-in
  group of the email templates, their links and safety lines fixed.
- **Audit:** every set-up, sign-in, refusal, change, reset and switch, in the same transaction as its write. No address
  of a stranger, no code and no link is ever in a row.
- **Turning off a person's sign-in** (Settings, Staff) ends their portal sign-in at the next request, as today, since
  every request reads their status.

**It must never:** email a code that signs staff in; accept a password alone; let a parent's passkey or session reach a
staff page; tell a visitor whether an address is staff; or leave the club with no way in.

## 9. Slices

1. **The tables, the finish and a passkey.** Portal sign-in's switch (off), a set-up link an Admin sends, adding a
   passkey from it, and signing in with it.
2. **Password and app.** The other choice on the link's page, the two steps at the door, backup codes, the limits.
3. **Your account.** Section 4.
4. **Getting back in.** Reset my password, an Admin's reset, the staff home line, **Get an Admin back in**.
5. **Setup.** Section 6.
6. **Finish.** Health, the runbooks, the counts after a change of address, `docs/conformance.md`, `PRODUCT.md`.

The switch can't be turned on in a released version until slice 4 is in: before that, a lost phone has no way back.
Every slice gets a security review and lists its changed words, old and new. Screens not in the mock (backup codes, the
password and app set-up, **Get an Admin back in**) are the parents' screens with staff words; the slice that builds one
shows it first. The browser tests gain a real staff sign-in, which they can't have today.

## 10. Risks

- **The portal guards the accounts that see everything.** Today Microsoft and Google do. Hence two steps always, no
  emailed code and no remembered device.
- **Leaving the club.** A club that closes a volunteer's Microsoft account ends their staff access with it. With portal
  sign-in, someone must turn it off in Settings, Staff. The runbook for the end of a season says so.
- **An unused set-up link is email-only access** until it is used, as an invitation is today. Hence 3 days and one use.
- **A club with one Admin.** Two are asked for, and the server's command is the last way back.

## 11. The owner's answers (2026-12-21: each as recommended)

| # | Question | Answer |
| --- | --- | --- |
| 1 | May someone who signs in with Microsoft or Google also keep a passkey here? | No. One kind each, so closing their Microsoft or Google account still shuts them out |
| 2 | Should staff be able to stay remembered on a device? | No. A passkey is one tap, so only password users notice |
| 3 | How long does a staff set-up link last? | 3 days. A parent's lasts 7, but a staff account sees every family |
| 4 | Does an existing club start with this off? | Yes, until an Admin turns it on |
