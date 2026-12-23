# Signing in the portal, and signing services as plugins — design

**Status:** approved by the owner on 2026-12-21, with every recommendation in section 11. Slices 1 to 7 are built (issues #304, #305); 8 to 10, DocuSeal, are not.
**Asked for by:** the owner, on 2026-12-21 (issue #261): forms signed in the portal itself (#266), then Documenso as a
plugin, then a second service (#268), all in one spec, built in that order.
**Mock:** `design/mocks/signing/index.html` (open it from a checkout).
**Overrides, once built:** section 2 of `2026-11-28-accounting-plugin-design.md` where it keeps Documenso in the core,
and section 9 of the v1 spec where it says every form is signed in Documenso. Until a slice ships,
`docs/agents/forms.md` describes the code; the slice that changes a rule changes it there in the same commit.
**Not for the pilot:** #204 uses Documenso as it is, and waits for none of this.

Words used here. A form is **signed here** when the guardian signs it in the portal itself. A **signing service** is an
outside system that shows and seals a document: Documenso today. A **record** is what the portal keeps to show who
signed what.

## 1. What changes for people

| Who | Today | After |
| --- | --- | --- |
| A club with no Documenso | Forms are "coming soon", or on paper | Staff write a form in the portal and parents sign it there |
| A club with Documenso | Every form is a Documenso template | The same, and any form can be signed here instead |
| A parent | Reads and signs in Documenso's frame | On a form signed here: reads it on the page, types their name, presses **Sign this form** |
| Staff who chase forms | One matrix, reminders, downloads | The same screens for every form, however it is signed |

## 2. A form signed here

### Staff write it

On a form requirement's page, the card "The form to sign" gets a choice, **How it's signed**:

- **Signed in the portal**: "Families read it and type their name."
- **Signed in Documenso**: "Families sign a PDF you set up in Documenso.", by the name of the signing service that is on. Left out while none is on.

With the first, staff write the words in the editor club messages use (`RichTextEditor`): headings, bold, italic,
underline, lists and links. No pictures and no files (answer 1). The server rebuilds the words from the same
allowlist (`checkBody()`, with an empty set of pictures). Staff then choose who must sign, as today, and press **Save the form**.
The permission is the one that attaches a template today (`SETUP` in `src/app/staff/(app)/seasons/form-actions.ts`).

The portal adds the lines that tie a form to a person: who it is for, the season and the club's name. Staff don't type
a student's name, and there are no blanks to fill in. The page keeps two sentences by the editor: "Have the club's
lawyer read the words before families sign them." and "Don't ask for allergies, medicines or other health details:
signed forms are kept for good." (#273).

### Changing the words

Each save is a new version, and a saved version is never changed.

- Nobody has signed: the next guardian to open it reads the new words.
- One guardian has signed and another hasn't: the second signs the version the first signed.
- Everyone has signed: it stays signed, on the version they signed.

By **Save the form** the page says what the press does. The first time: "Families can sign this form as soon as you save
it." Later: "A form anyone has signed keeps its words. Everyone else signs the new ones." The answer is "Saved. Families
can sign it now.", and the card then shows the words, who signs, and one button, **Change the form**.

A form that must be signed again by everyone is a new requirement.

### A parent signs it

The first step is today's: the page shows the consent text, and the guardian presses **I agree to sign
electronically** (`signature_consent`, unchanged). Then the same page shows:

1. The form's words, in full, in the page. No frame, and no scrolling box inside the page.
2. "Signing for Maya Ortiz" and the field **Type your full name**, which starts empty.
3. The button **Sign this form**.

The press sends the request's id, the version on the screen and the typed name. The server:

- finds the request within the session's family (`findMyForm()`), and refuses as today for anything else;
- checks the guardian can still sign, under the same locks as today (`goneSigners()`), and has consented;
- refuses a version that is no longer the one to sign. The notice sits above the new words and takes the focus: "You haven't signed yet. The club changed this form while you were reading, so please read it again and then sign.";
- refuses an empty name, or one over 200 characters;
- stores the signature, the state and the audit rows in one transaction.

A second press changes nothing. Presses are counted under the limit opens have today (`form_open_parent`). The typed name doesn't have to match the name on file
(answer 4): both are kept.

There is no **Decline** button. A guardian who won't sign simply doesn't, and the consent text already offers paper.

### Every guardian must sign

"Every guardian" means every guardian with a sign-in for the family when the first one signs. That list is then fixed.
Documenso's limit of two doesn't apply, so the state "Waiting for the other guardian" becomes "Waiting for another
guardian", and a guardian who has signed reads who is left: "Thank you, you've signed. It still needs Sam Ortiz to sign,
and then we'll email you a copy." If a guardian on the list is removed or blocked before signing, the form starts
again, as it does today (`formsForGoneSigner()`). If a student moves family, `formsForMovedStudent()` applies as today:
a finished form goes with them, an unfinished one starts again.

## 3. The record

When the last guardian signs, the request is complete at once. Nothing is fetched and nothing is sealed later, so the
states "Signed, being finished" and "waiting for the sealed copy" never apply to a form signed here.

The record is one JSON file, written in the same transaction into `signed_form_evidence` and `signed_form_file` (a new
kind, `portal_record`):

- the form's title, season, club, family and student, by the names they had then;
- the words, in full, with the version's number and the SHA-256 of its stored text;
- for each guardian: the name on file, the typed name, the email address, the time, the IP address and the browser;
- each guardian's consent, with the version of the consent text.

The file's own SHA-256 is kept beside it, as for every evidence file. Evidence is never deleted, as today.

**The parent's copy.** Each guardian who signed is emailed the form's words, who signed and when, and that SHA-256
as the last lines: "Record code: 3f9a…" and "Keep this email. This code can show whether the club's record was changed
later." The parent's own page leaves the code out; the staff page has it. It uses today's claim (`signed_form_copy`) and a new email in the Emails
catalog. The form's page offers **Open the signed form**, a page made for printing. The rule for a student who changed
family holds: the names and the words are shown only when every signer is a guardian of this family (`signedWithin()`).

**What it proves, said plainly.** The portal shows that a signed-in person, at a known address, agreed to these exact
words at this time. The code in the guardian's own email shows whether the record was changed afterwards. It isn't a
digitally sealed PDF, and no screen says it is. Federal law asks for a "sound, symbol, or process" made "with the
intent to sign" (15 USC 7006); whether this record is enough for a given form is a question for the club's lawyer.

## 4. Tables

| Table | Change |
| --- | --- |
| `form_version` (new) | One saved state of a form's words: `requirement_id` (restrict), `n` from 1, `body`, `sha256`, `saved_by`, `saved_at`. Never changed. A requirement with a signature can't be deleted, as today |
| `form_signature` (new) | One guardian's signature: `request_id`, `parent_id`, `version_id`, `typed_name`, `name`, `email`, `signed_at`, `ip`, `user_agent`, `ended_at`. One open row per request and guardian. Starting again stamps `ended_at`; no row is deleted |
| `signature_request` | Gains `signed_in` (`portal`, or a signing plugin's key). `envelope_id` and `envelope_status` become `document_id` and `document_status`: every service has both, and they are null for `portal` |
| `requirement.form` | Gains `signedIn`. For `portal` it holds only that and who signs. Existing settings read as `documenso` |
| `signed_form_evidence` | Gains `signed_in`; `envelope_id` becomes `document_id`, null exactly when signed in the portal |
| `form_withdrawal` | Its key becomes the service and the document's id |

`document_id` stays in the core on purpose: the request's state, its withdrawal and its evidence are the core's, and
the core needs to name the document without knowing the service. `RequestSigner.recipientId` becomes text.

Copying a season copies the current words of a form signed here as version 1 of the new requirement. New tables go in
`KEPT_TABLES`. None is keyed by a QuickBooks id, so a change of company clears nothing.

## 5. The signing kind of plugin

`PluginKind` gains `"signing"`, one on at a time (`ONE_AT_A_TIME`). With none on, the core stands whole: forms are
signed here. The core keeps consent, requests and their states, the matrix, reminders, evidence and copies. A plugin
fills one slot, `signing.service`:

| Part | What it does |
| --- | --- |
| `ready()` | Whether it is connected |
| `templates()` | Its templates, by id and name, or null when they can't be listed |
| `checkTemplate(id, appliesTo)` | What the portal needs of a template, or sentences staff can act on |
| `makeDocument(ask)` | Makes the document for a request, names filled in, its own emails off; finds one left by an earlier try |
| `read(documentId)` | The document's state, who has signed, when it was completed |
| `signingPlace(documentId, signer)` | Where this guardian signs: a frame's address, or a page to go to. Read each time, never stored |
| `withdraw(documentId, how)` | Deletes an unsigned document, cancels one with a signature |
| `evidence(documentId)` | Its proof files, each with its kind |
| `sealAgain(documentId)` | Optional: Documenso only |

The rules that hold today move into the core's side of the slot, so every service meets them: state comes only from
`read()`, never from a webhook or a frame's message; the consent comes before anything is made; a signing address goes
only to the guardian it belongs to; an unsigned document that is no longer right is withdrawn and made again.

The pages, words and matrix take the service's `name`. "Documenso" stays only in its own plugin.

As built (slice 5): `signingPlace(signer)` is a method of what `read()` answers, not a call of its own, so an open of a
form asks the service once. The slot has two more parts, `templateHelp()` (what staff read by the template picker) and
an optional `asked()` (for the service's own note of the worker's pass). The worker's forms jobs stay the core's and go
through the slot, as the store's job does, so Documenso's plugin names no job.

### Documenso moves

`src/lib/documenso/`, its settings, template rules, webhook work and jobs go to `src/plugins/documenso/`. For a club
using it, nothing changes on screen:

- the webhook's address stays `/api/documenso/webhook`, because clubs have pasted it into Documenso;
- `Settings.Forms.ReadWrite` keeps its name, because roles hold it, and becomes the plugin's own (`own: true`);
- its settings keep their stored keys, and its Settings page keeps its address;
- a migration adds `documenso` to `plugins.on` where Documenso's address is stored;
- the audit actions keep their names.

Forms settings already accept an https address that isn't the club's own server, so Documenso's own hosted service may
work with no server to run. Slice 6 tries it by hand and writes the answer in the runbook.

### Turning one on or off

On Settings, Integrations, under **Signing**, an Admin turns a service on, as with accounting
(`Settings.Integrations.ReadWrite`). Turning one off is refused while anything is half done, in words, with where to
settle it: a form waiting for a signature, a signed form still being sealed, evidence not yet kept, or a document still
to withdraw. Signed forms stay readable and still count, because the core holds them. A form that used the service reads
"Not ready yet" until staff choose "Signed in the portal" or attach a template of the next one. The dialog says how many
forms that is before the press.

As built (slice 7): a document an open began and never finished, which no guardian was given, is handed to the worker to
withdraw by the press, and so is one nobody has signed for a form the club no longer asks for (an earlier season's);
turning off waits for that as for any other withdrawal. One of those that somebody has signed is refused with its own link.
A declined form is not half done: once the service is off, staff start it again without asking the service, and the declined
document stays there.

**Turned off anyway** (the owner's decision of 2026-12-22, which overrides "Turning one off is refused while anything is
half done" for this one press): a club whose service is gone for good, or lost a document, could never turn it off. Below
the refusal, "Turn off Documenso anyway" says in its dialog what is lost and asks the service nothing. Unfinished forms go
back to not opened, and a signed form still counts though its signed copy stays only in the service.

## 6. The second service: DocuSeal

Chosen over SignWell (answer 3). From each service's own documentation, read on 2026-12-21:

| What the portal needs | DocuSeal | SignWell |
| --- | --- | --- |
| List templates | Yes | No such call found |
| Names filled in that the signer can't change | Yes (`readonly`) | Not shown |
| The portal's own id on a signer | Yes (`external_id`) | Only as metadata |
| Its emails off | Request emails yes; copies to check | Off by default when embedded |
| Proof | Signed PDF and an audit PDF | Signed PDF with an audit page inside |
| Failed notices sent again | Yes, for 48 hours or more | Not shown |
| Run by the club itself | Yes, with a paid seat | No |
| Price | $20 a month for a seat, and $0.20 a signed form | 25 a month free with a card on file, then up to $0.85 |

**No outside script on a parent's page.** Both services embed with a script of their own. A script on a portal page
could read everything on it, so the portal doesn't load one. The guardian presses **Sign on DocuSeal**, signs on
DocuSeal's own page, and comes back, as with a Pay link. By the button: "You'll sign on DocuSeal's website, then come
back here." The portal then reads the state from DocuSeal. Until it answers, the page says "We're checking with
DocuSeal. If you signed, you don't need to sign again."

**What it is sent.** The names of the student or family, and each signing guardian's name and email address. Before an
Admin connects it, the page says: "For every form signed there, DocuSeal gets the name of the student or family, and each signing guardian's name and email address." Today's Documenso runs on the club's own server and sends them nowhere.

**Proved by hand first,** as Documenso was, in a report beside this spec: whether every email to signers can be switched
off; whether the way back works on a phone; what an archived document still allows; whether documents can be deleted
from DocuSeal; whether its proof holds the document's hash; and its limits on calls. If one fails, the owner chooses
again before anything is built.

## 7. Privacy rules this keeps

- The family comes from the session only. The action takes a request id, a version id and a name, and looks both ids up within the family.
- `form_version` holds the club's words and no family's data. `form_signature` is read by a parent only through their own family's request.
- The form's words are drawn by `renderBody()`, never as HTML. The typed name is text only.
- Staff reads of a signed form are audited before anything is shown, as today (`forms.evidence.read`, `forms.evidence.download`).
- New audit actions, each in its write's transaction: `forms.words.save`, `form.sign`, `plugins.signing.on`, `plugins.signing.off`.
- Every page about a signed form is `no-store`, the printed one included. No push or calendar item says what a form holds.
- A signing plugin's connection modules join `STAFF_ONLY_IMPORTS`; the core's signing code stays parent code and imports none of them.
- Both families in `seedTwoFamilies()` get a form signed here, and the action is tried as family A with family B's ids.

## 8. Slices

Part one, signing here (#266):

1. **Staff write a form.** `form_version`, "How it's signed", the editor, Save, copying a season.
2. **A parent signs it.** `form_signature`, `signed_in`, the page, the action, "every guardian", a guardian who leaves, a student who moves.
3. **The record.** Evidence in the same transaction, the emailed copy, the page to print, the staff evidence page.
4. **Staff's other screens.** The matrix, reminders, Start again, the staff home, the words where no service is on, and the "coming soon" setting.

Part two, plugins (#268):

5. **The kind and the slot,** with Documenso behind it and every file still where it is. The renamed columns.
6. **Documenso's files move** to its plugin: settings, pages, webhook, jobs, Health. Its tests pass unchanged but for paths. Hosted Documenso is tried by hand.
7. **Turning a signing service on and off.**
8. **DocuSeal proved by hand,** and its report.
9. **DocuSeal: connect it** and attach a template.
10. **DocuSeal: signing, proof and withdrawal.**

The full words of the signed copy's email go to the owner before slice 3 is built, and those of the turn-off dialog
before slice 7. Slices 1 to 4 can ship as one pull request, and 5 to 7 as another. Slice 8 is the point to stop if DocuSeal doesn't pass.

## 9. Out of scope

Blanks and tick boxes inside a form, drawn signatures, sealed PDFs made by the portal, forms signed by students or
staff, notaries, medical information (#270), removing Documenso from `deploy/`, and a third service.

## 10. Risks

- **Proof is weaker than a sealed PDF.** Someone who runs the server could change a record. The guardian's emailed code is what would show it. A club that wants more uses a service.
- **The state rules move.** They are the most careful code in the forms area. Slice 5 changes no behavior, and Documenso's tests must pass before slice 6 moves a file.
- **Renamed columns** can't be undone by going back to an older release without a restore. The migration says so.
- **DocuSeal's prices and rules** are its own and can change.
- **A lawyer** hasn't seen a record. One should read a sample before the first club uses it; the runbook gets that check.

## 11. The owner's answers

Answered on 2026-12-21, each as recommended.

| # | Question | Answer | Why |
| --- | --- | --- | --- |
| 1 | May staff attach a PDF in place of writing the words? | No, words only at first | A phone's browser often shows only a PDF's first page, so a parent could sign what they never saw. A club with a PDF pastes its words in |
| 2 | Is the signed copy a page to print, or a PDF? | A page to print, and the words in the email | A PDF needs a new dependency, and proves nothing the record doesn't |
| 3 | Is DocuSeal the second service? | Yes, if it passes the check by hand | It lists templates, locks the names it is given, and can run on a club's own server |
| 4 | Must the typed name match the name on file? | No, keep both | A nickname or a misspelled record would stop a parent who did nothing wrong |
| 5 | What is chosen first for a new form? | Signed in the portal | It works for every club with nothing to set up |
| 6 | May a form be signed here while a service is on? | Yes, chosen for each form | A short permission slip can be signed here while a contract stays in Documenso |
