# Letting staff back in, and turning off people who leave

Staff sign in with Microsoft or Google, or, in a club that has portal sign-in on, with a passkey, or a password and an
authenticator app, that the portal keeps. This runbook is for portal sign-in: somebody has lost what they sign in with,
the portal's address has changed, or the season is over and people are leaving. **Settings**, **Staff sign-in** says
whether portal sign-in is on. Only an Admin can do what is written here.

Keep two Admins, always. An Admin can't reset their own sign-in, so with a second one, each can let the other back in.

## Which way back fits

| What happened | What to do |
|---|---|
| Forgot their password, still has the authenticator app or a backup code | They press **Reset my password** on the staff sign-in page. The emailed link works once, for 1 hour. Signing in still asks for the app's code. |
| Lost the phone with their app, still has a backup code | They sign in with their password and the backup code. Then, on **Your account**, **Set up a new authenticator app**, which also gives them new backup codes. |
| Lost a phone or computer with a passkey, still has another passkey that works | They sign in with the other one. Then, on **Your account**, **Remove this passkey** beside the lost one. |
| Never set up, and their link has run out (it lasts 3 days) | On their row in **Settings**, **Staff**, press **Email a new link**. If you learned of it from a message, check first that they sent it. |
| Lost everything they sign in with (someone with a password: their backup codes too) | [Call them back](#before-you-reset-call-them-back), then [reset their sign-in](#resetting). |
| Someone else may have their phone, password or passkey | Press **Turn off sign-in** on their row at once: it needs no call, and signs them out everywhere. Then call them back, and when you have reached them turn it back on and reset it straight away: until the reset, the lost phone, password or passkey works again. If their row has no **Reset sign-in**, they never set one up: press **Email a new link** (or **Email a set-up link**) instead, which ends any link they had. |
| Can't sign in with Microsoft or Google | That account is looked after where the club manages it, not here. Reset only if they are to use a passkey or a password from now on. |
| No Admin can get in | [When no Admin can sign in](first-install.md#when-no-admin-can-sign-in): a command on the server, then **Get an Admin back in**. |

Someone with a passkey and no password can't use **Reset my password**, and has no backup codes. If they have no other
passkey, they need a reset.

**Their email address changed.** A reset won't do: its link goes to the old address. Call them back first, as below. Then
add them again in **Settings**, **Staff** with the new address and the same roles, and turn off the old row's sign-in.
A message that says "I have a new email, please add me" is just how someone would pretend to be them.

## Before you reset: call them back

A staff account can open every family's records, and the reset's email goes to a mailbox someone else may hold. So the
check that matters is made by a person, before the press:

1. Take the request, but don't act on it while the caller is on the line, however urgent it sounds.
2. Find a phone number the club already has for them, in the club's own records or from another board member. **Never use
   a number that came with the request.**
3. Call them on that number. Make sure it is them, that they asked for this, and that they can open the mailbox their
   sign-in uses.
4. **If a phone is lost or stolen, don't count on that phone's number.** Whoever has it may answer, and may be able to
   read their mail on it. See the person face to face, or call another number the club already has. Before you reset, have
   them change their email password and sign the lost phone out of their mail, since the new link goes there.
5. If you can't reach them, or they didn't ask, don't reset. Tell another Admin.

A request from an Admin gets the same call. So does one that comes from somebody "for" them.

## Resetting

1. Sign in as an Admin and open **Settings**, **Staff**.
2. On the person's row press **Reset sign-in**.
3. Say why in a few words. Only staff can see it: it is kept in the audit log.
4. Tick **I called them back on a number the club already has**, and press **Reset sign-in**.

One person can be reset three times a day. The portal refuses a reset, and removes nothing, while outgoing mail isn't
working, or when no other Admin could get in.

## What they get, and what they do next

They are signed out everywhere at once. Their passkeys, password, authenticator app and backup codes are gone, and so is
their tie to a Microsoft or Google account. Their name, email and roles stay. If they could read students' health details,
they can't now, until an Admin chooses them again.

They are emailed "Your <club> staff sign-in was reset", with a link that works once, for 3 days. It opens a page where
they press **Add a passkey**, or **Use a password instead** and set up an authenticator app. A password comes with ten
backup codes, shown once: they save them somewhere that isn't the phone.

Someone who used Microsoft or Google can still sign in with that account after a reset. To shut that account out, turn
off their sign-in instead.

For a week, every other Admin sees on their staff home who reset whose sign-in, and when. If you see one you didn't expect,
ask whoever did it, and read their reason in the audit log.

## When the email couldn't be sent

The page says so. Their old sign-in is gone all the same, so don't reset again.

1. Open **Settings**, **Outgoing mail** and put it right (the **Health** page's mail line says what failed).
2. On the person's row in **Settings**, **Staff**, press **Email a new link**.

## After a change of the portal's address

A passkey works only at the address it was made at, so a new address stops every staff passkey. Passwords, authenticator
apps and backup codes keep working. Everyone is signed out.

The address is `APP_URL`, in `deploy/.env` on the server.

**Before you change it:**

1. Open **Health**. Under the portal's address it says how many staff would be locked out, because they have only a
   passkey.
2. For each of them, call them back, reset their sign-in, and have them choose a password and set up an app from the link.
   Wait until they have finished: a link emailed before the change opens the old address.
3. Make sure one Admin has a password and an app, or uses Microsoft or Google. An Admin can't reset their own sign-in:
   another Admin does it. If you are the only Admin and have only a passkey, use **Get an Admin back in** now ([when no
   Admin can sign in](first-install.md#when-no-admin-can-sign-in)) and choose a password there.
4. If staff use Microsoft or Google, be ready to change the redirect address there too: the address Microsoft or Google
   sends people back to. Nobody can sign in with them until it matches. It is the portal's address with
   `/api/auth/staff/callback/microsoft` or `/api/auth/staff/callback/google` after it.

**After you change it,** in this order:

1. **An Admin gets in.** With a password and an authenticator app, or with Microsoft or Google once its redirect address is
   changed. If no Admin can, use **Get an Admin back in** ([when no Admin can sign
   in](first-install.md#when-no-admin-can-sign-in)).
2. Open **Health**. Its **Staff sign-in** line says how many people have a passkey made at another web address, and how
   many of them have no other way in.
3. Open **Settings**, **Staff**. The rows of the people with no other way in start "Can't sign in now".
4. If a row says a backup code still works, and the person has one, they sign in with their password and the code and set
   up a new app on **Your account**. For everyone else, call them back and [reset their sign-in](#resetting), one at a
   time. A change of address is a good moment for someone to pretend to be locked out, so make every call.
5. Tell all the staff that anyone who still gets in should open **Your account**, add a passkey at the new address if they
   want one, and remove the old one. Someone who already has a new passkey isn't marked on **Settings**, **Staff**.

The line's note goes once nobody has an old passkey left; until then, if everyone has another way in, it does no harm. The
portal emails nobody about the change.

## At the end of a season: people who leave

With Microsoft or Google, closing a person's account there ends their way in here. With portal sign-in nothing outside the
portal does, so someone has to turn it off. When a season ends, and whenever someone leaves the board:

1. Sign in as an Admin and open **Settings**, **Staff**.
2. Read down the list. For each person who has left, press **Turn off sign-in**. They are signed out everywhere at
   once, and can't get back in. Nothing they did is removed. Do it for those who use Microsoft or Google too.
3. For those who stay in another job, change their roles and press **Save roles**.
4. Check that two Admins are left who can both sign in today. If an Admin is leaving, make the new one an Admin, and see
   them sign in, before you turn the old one off.

Someone who comes back gets **Turn sign-in back on**. If they ask by phone or message, call them back first, as for a
reset. Turning it on signs nobody in: they sign in again with what they used before. Somebody who has nothing to sign in
with shows as someone newly added does. If they are to use a passkey or a password, press **Email a set-up link** on
their row (it may say **Email a new link**); with Microsoft or Google they just sign in. Until they have, an
Admin among them doesn't count as one of your two. If they could read students' health details, an Admin has to choose
them again.
