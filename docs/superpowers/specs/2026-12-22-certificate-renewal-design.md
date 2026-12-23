# The portal renews its own Microsoft sign-in certificate — design

**Status:** approved by the owner, 2026-12-22 (#352), with the owner's three answers of that day in it (section 9). Slice R1 is built (#367); R2 and R3 are not. The mock is
`design/mocks/certificate-renewal/index.html` (open it from a checkout), screens 1 to 7.
**Asked for by:** the owner, 2026-12-22 (#338; the research is #316).
**Overrides, as each slice ships:** "Automatic certificate rotation" and "removing old certificates from Entra
automatically" in section 8 of `2026-11-09-certificate-credentials-design.md`. The rest of that spec stands.

Words used here. **The certificate** is the one the portal makes to prove itself to Microsoft, for staff sign-in and,
with Microsoft 365 mail, for sending email. **At Microsoft** means on the club's app registration in Entra.

## 1. The rules

1. **The portal is never left without a working certificate.** The one in use stays in use until Microsoft has accepted
   the new one.
2. **No new permission and no secret.** Microsoft lets an app add its own next certificate while it still holds a valid
   one ([addKey](https://learn.microsoft.com/en-us/graph/api/application-addkey?view=graph-rest-1.0): "An application
   doesn't need any specific permission to roll its own keys").
3. **By hand still works.** Replace certificate, the script and Check and switch stay as they are.
4. **Someone is told in time.** If renewing fails, there are at least 30 days left to do it by hand.

## 2. What it needs: the Object ID

Microsoft wants a signed proof that names the app by its **Object ID**. The portal keeps only the Application (client)
ID, and an app with no permissions can't be counted on to look its Object ID up. So a person copies it once.

- The Microsoft form has a third field, **Object ID**, required at the next save. The setup script prints it with the
  other two. By hand, it is on the app's **Overview** page.
- The app also has an entry under **Enterprise applications**, with a different Object ID. The field's hint says which
  one to copy. A value equal to the client ID is refused on the spot.
- A club already set up keeps signing in without it. Its sign-in settings offer **Add the Object ID**.
- There is no other switch: with an Object ID the portal renews, and without one it doesn't.

## 3. When and how it renews

**When.** The worker renews when either is true:
- the portal has never renewed this app's certificate by itself. So the first renewal comes minutes after the Object ID
  is saved, and proves the whole way works while the first certificate still has most of its two years;
- the certificate has 60 days or less left.

**How.** Each step can be stopped and picked up again:
1. **Make** the next certificate, unless one is already waiting. One an Admin made by hand and left waiting is used.
2. **Ask** whether Microsoft already accepts it. If so, go to step 4.
3. **Add** it at Microsoft with `addKey`, once, and note when.
4. **Switch** when Microsoft accepts it, and not before an hour after adding: Microsoft's servers don't all learn of it
   at once. The old one is retired and its key deleted, as Check and switch does today.

**If it fails,** it tries again the next day. Not being accepted 24 hours after adding is a failure too.

**How long a new one lasts.** 180 days, the longest Microsoft recommends (the owner's answer 2). So the portal renews
about every 120 days, three times a year. One made by hand still lasts two years, since a person has to replace it. If
Microsoft refuses a waiting two-year one for its length, the same try makes a 180-day one and offers that.

**Afterwards.** Once an old certificate the portal added has **expired**, the portal removes it at Microsoft. It doesn't
remove one sooner: a restored backup may still need it. It never removes one a person added, because it can't know its
key's id. The setup script already says what to do about those.

## 4. What staff see, in words

**The Microsoft card** (Settings, Staff sign-in; `Settings.SignIn.ReadWrite`). It shows one notice at most. The status
stays "Working" while the certificate in use works.

| When | The notice | The button |
| --- | --- | --- |
| Renewing | "Renewing now. The portal switches to the new certificate in about an hour, and staff can keep signing in." | none |
| No Object ID | "Add the app's Object ID, and nobody has to replace this certificate by hand." | **Add the Object ID** |
| Wrong Object ID | **The certificate wasn't renewed.** "Microsoft didn't recognize the Object ID. Copy it from the app under App registrations, not Enterprise applications." | **Change the Object ID** |
| Microsoft can't be reached | **The certificate wasn't renewed.** "The portal couldn't reach Microsoft. It tries again tomorrow." | none |
| Microsoft refuses the new one, or doesn't accept the new one within a day | **The certificate wasn't renewed.** "A new certificate is ready. Add it to the app at Microsoft, then check it here." | **Add the new certificate** |
| Expired, or can't be read | As today | As today |

- In the last 30 days a failure's notice ends with "This one expires <date>.", in place of today's separate notice.
- All three buttons open the steps page at the Microsoft form. On a failure the new certificate is already waiting
  there, with today's Download certificate and Check and switch.
- While the portal renews, the steps page shows the "Renewing now" sentence in place of Download certificate and
  Discard replacement, so nobody adds it a second time.
- The details gain "Object ID", and "Renewal: By itself, from <date>" once one has worked.

**The Microsoft form.** The field **Object ID** comes last, a `TextInput` with the hint "From App registrations, not
Enterprise applications. It lets the portal renew its certificate."

**Health** gets a line, **Staff sign-in**, covering every provider that is set up:
- Working: "Staff can sign in with Microsoft. The certificate renews by itself." Without an Object ID: "Staff can sign in
  with Microsoft. The certificate expires <date>."
- Needs attention: "The Microsoft certificate expires <date>, and the portal couldn't renew it.", with **Open sign-in
  settings**. Also for a credential within 30 days of its end, expired or unreadable, in the staff home's words;
  Google's client secret counts when its end date was given.
- One bad night bothers nobody: a failed renewal shows here after 3 days, or at once when it is the first.

**The staff home** keeps today's warning, its states and its button, **Open sign-in settings**.

**An email to every Admin** 30 and 7 days before expiry, only while no renewal has worked (the owner's answer 1):

> **Subject:** Staff can't sign in with Microsoft after November 9
>
> The certificate that lets staff sign in with Microsoft expires on November 9, 2028, and the portal couldn't renew it.
> The portal can't send email after that day either.
>
> To replace it, open this link:
>
> (the address of the sign-in settings)

"And the portal couldn't renew it" is left out for a club with no Object ID. The sentence about email is there only when
the portal sends through Microsoft 365.

**Words that change**

| Where | Now | Then |
| --- | --- | --- |
| Staff home, before expiry | "Microsoft: the certificate expires <date>. Use Replace certificate under Sign-in." | "Microsoft: the certificate expires <date>, and the portal's email stops with it. Use Replace certificate under Sign-in." (only with Microsoft 365 mail; the words for a waiting replacement gain the same) |
| Staff home and Health, once expired (the owner's words, 2026-12-22, #391) | "Microsoft: the certificate expires <date>. Use Replace certificate under Sign-in." | "Microsoft: the certificate expired <date>, so staff can't sign in with it, and the portal's email has stopped. Use Replace certificate under Sign-in." (the part about email only with Microsoft 365 mail) |
| The card's status | "Working. Microsoft accepted the certificate." | "Working" |
| Certificate, on the card | "Thumbprint …, expires <date>" | "Expires <date>"; the steps page keeps the thumbprint |
| By-hand steps, step 5 | "On the app's Overview, copy the Application (client) ID and Directory (tenant) ID into the form below." | "On the app's Overview, copy the Application (client) ID, Object ID and Directory (tenant) ID into the form below." |

## 5. How it is built

- **Core, not a plugin,** and no new dependency: `jose` signs the proof, `fetch` makes the call.
- **Where.** `src/lib/auth/certificate-renewal.ts`, run by the worker (`src/lib/jobs/runner.ts`) before the jobs that
  send mail, guarded like the others. On most wakes it reads one row and stops.
- **The proof.** A JWT signed with the certificate in use: `aud` `00000002-0000-0000-c000-000000000000`, `iss` the
  Object ID, 10 minutes. It is a function of its own beside `signEntraAssertion()`, never a flag on it.
- **The data.** `objectId` joins the Microsoft provider's saved settings, with no migration. `provider_certificate`
  gains three nullable columns: `entra_key_id` (Microsoft's id for it, from the answer to `addKey`), `added_at` and
  `removed_at`. The last try and why it failed is one setting, a short code and times.
- **The locks.** The calls to Microsoft run outside any transaction. The switch takes the provider lock, then the
  certificate lock, as a save does, and reads again that both certificates are the ones it checked. If an Admin
  replaced, discarded or removed something meanwhile, it stops.
- **Audit.** Made, added, put into use, retired, refused and removed at Microsoft, each naming the thumbprint, by "the
  portal". A refusal is written once per failing spell, not daily.
- **The mail** goes through the one mail path to each active Admin's sign-in address, joins the Sign-in group of the
  email templates, and is claimed before it is sent so two wakes never send it twice.

**It must never:** retire the certificate in use before the new one is accepted; ask for a Microsoft permission; send a
key, a proof or Microsoft's raw answer to the browser, a log or an audit row; follow a redirect with a token; remove a
certificate it didn't add; or call Microsoft for a club that uses only Google.

## 6. Proved first, on a real tenant

Microsoft's pages describe this, and nobody here has done it. Before R2 is built, a throwaway app registration in a test
tenant answers:

1. Does an app with only today's sign-in permissions add its own certificate?
2. Does the proof need the Object ID, or would the client ID do? If the client ID does, section 2 goes, and every club
   renews with nothing to copy.
3. What does Microsoft answer for a wrong Object ID, a certificate that is too long, and the same one added twice?
4. How long until sign-in accepts the new one?
5. Can an expired one be removed this way?

An agent writes the script, and the owner runs it: it needs an administrator of the tenant. It makes the app and
deletes it at the end. If the answer to 1 is no, R2 and R3 stop, and R1 still stands.

## 7. Slices

1. **R1. Nobody misses an expiry.** The sentence about email on the staff home, the Health line, the two emails to Admins.
   Needs nothing from section 6.
2. **R2. The renewal.** The proof on a real tenant, the Object ID (the form, setup, the script), the job, the card.
3. **R3. Tidying up.** Removing expired ones at Microsoft, the runbooks (`mail.md`, `health-warnings.md`,
   `first-install.md`), `docs/agents/operations.md`, `docs/conformance.md`.

Tests stand in for Microsoft from outside, following what section 6 saw: a stop after every step, two workers at once,
an Admin's press in the middle, each refusal, and a certificate accepted late. R2 gets a security review. All three are
the owner's to merge.

## 8. Risks

- **It runs unattended on the way in.** Hence rule 1, the hour's wait, the first renewal at once, and by hand kept.
- **A portal switched off for more than about two months** can wake with an expired certificate, which can't renew itself.
  By hand, as today. A backup more than two months old can hold one too: `docs/agents/operations.md` and the restore
  runbook say so in R2.
- **A second copy of the portal's database,** such as a test restore on another machine, renews on its own and adds a
  certificate the real portal doesn't use. It is harmless: neither removes one that still works.
- **Microsoft may change the call.** The first sign is a failed renewal with 60 days left.

**Not in this change:** certificates from a club's own authority, renewing Google's secret, Microsoft's clouds for
governments and China, and Documenso's signing certificate.

## 9. The owner's answers, 2026-12-22

| # | Question | Answer |
| --- | --- | --- |
| 1 | Should Admins be emailed when a certificate is about to expire and renewing hasn't worked? | Yes, 30 and 7 days before |
| 2 | How long should a certificate the portal renews last? | Always 180 days (two years was recommended) |
| 3 | When is the first renewal? | As soon as the Object ID is saved |
