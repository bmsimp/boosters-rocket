# Parents can read the portal in Spanish — design

**Status:** the owner answered its nine first questions on 2026-12-22 (section 1), and three
more the same day (section 16), with the words in section 15. Building waits until every family has been welcomed (the launch map, #204).
**Issue:** #347.
**Mock:** `design/mocks/spanish/index.html` (sign-in, Display, Home, Payments and a form's page in both languages; the staff
mark on a guardian; an email's Spanish words), at 390 and 1440 wide, with the real words.
**Builds on:** `2026-11-28-email-templates-design.md`, `2026-11-29-native-apps-design.md`,
`2026-12-21-parent-google-microsoft-sign-in-design.md`.

The idea in one line: a parent reads every page and email in English or Spanish, whichever they choose, and a word about
money, signing or sign-in is shown in Spanish only once a fluent person has read it.

## 1. The owner's decisions

| # | His decision (2026-12-22) |
| --- | --- |
| 1 | The spec and the mock now. Building starts after every family has been welcomed (#204) |
| 2 | An agent drafts the Spanish. A fluent person the owner finds reads the words about money, signing and sign-in before parents see any Spanish |
| 3 | A first visit follows the browser's language. A switch on the sign-in page and on Display changes it |
| 4 | Every portal offers Spanish. There is no club setting |
| 5 | Where a club rewrote an email in English, a Spanish reader gets the club's English until staff add Spanish words for that email |
| 6 | Every welcome email carries one fixed Spanish line saying the portal can be read in Spanish. Staff can also mark a guardian as a Spanish reader, so their emails are Spanish from the first |
| 7 | Parents first see Spanish all at once, when every parent page and email has it. It is hidden until then |
| 8 | After that, a pull request that changes English a parent reads brings its Spanish too. Ordinary words go live at once. Words about money, signing and sign-in show in English until the fluent person has read the Spanish |
| 9 | Spanish addresses parents as *usted*, in short, warm sentences |

## 2. What parents see

- **Before sign-in.** Every parent page there starts with the switch, **English** and **Español**, set-up and reset links
  included. A press keeps the choice on this device and draws the page again. The staff door stays English and has no switch.
- **Display.** A **Language** card with the same two choices and its own button, **Save the language**. The page doesn't
  change language as a radio is pressed. The choice belongs to the person, so it follows them to every device.
- **What stays as written.** The club's own words (season, step, form, event and message), QuickBooks' and the store's are
  shown as they are and marked as English for screen readers (WCAG 3.1.2). Names carry no mark and are never translated.
- **Dates and amounts.** `$1,234.56` in both. Dates use the month's name, in `es-US`: "6 ago 2027". No date is all numbers:
  `es-US` would write August 6 as 6/8/2027, which reads as June 8.
- **A form** is signed in the language the club wrote it in. Its page in Spanish says so in one line. Only the signing
  screen's own buttons follow the parent.
- **Payments** in Spanish says that QuickBooks' page may be in English.
- **The calendar** uses FullCalendar's `es-us` words. Its plain `es` starts the week on Monday, so it isn't used. `es-us` lacks
  four hints for screen readers (`moreLinkHint`, `closeHint`, `navLinkHint`, `eventsHint`), which the portal supplies. The
  calendar feed uses the guardian's saved language.
- **Page titles, errors and empty states** are translated like any other word. `offline.html` and `global-error.tsx`, which
  can't know the reader, carry both languages, English first.

One known limit: a club that writes a message in Spanish has it marked as English for a screen reader.

## 3. Whose language, in order

For someone **signed in**, the first of these that exists:

1. their own choice, saved on their record;
2. the staff mark, or the Spanish browser noted at an earlier sign-in (section 4);
3. the device's choice, a cookie;
4. the browser's language (`Accept-Language`; any `es` is Spanish);
5. English.

**Before sign-in**, only 3, 4 and 5. A page there never uses the address typed, nor whose link was opened, so its language
tells nobody whether an address is on file. Each refusal keeps its one answer, in the device's language. The mail that
follows is in the person's own language, and only its reader sees that.

The rules for the build:

- The cookie holds `en` or `es` and nothing else. Only the switch and Display write it.
- No language in the address, so `safeReturnPath()` doesn't change.
- `src/app/layout.tsx` has `lang="en"` fixed and can't see the path. `src/proxy.ts` passes a header naming the door, so staff
  and setup pages stay `en`.
- The switch is a small form that works before the page's script loads. Its action takes `en` or `es`, refuses anything else,
  and writes the cookie: no row, no count, no audit row. `beforeSignInAction` is allowed in one parents' file today, so **this
  spec names a second**, `src/app/sign-in/language-actions.ts`.
- Pages are already drawn per request, so no cache holds one language for another reader.

## 4. The sign-in change

At `finishParentSignin()`, in its transaction and under the person's lock, for someone with no choice of their own saved:

- a language pressed on this device is saved as their own choice;
- otherwise, with no staff mark and a Spanish browser, Spanish is saved as `browser`, so their emails follow (section 16, answer 1).

It sets no cookie, never refuses a sign-in and never changes the answer. Parents who stay signed in for weeks get the same
save after the daily renewal in `getParentState()`, as a statement of its own once the renewal has finished, because the
lock order there is person, devices, sessions.

A saved choice wins over the device's: a parent who saved English and presses Español before signing in lands in English, and
changes it on Display. That way a press by someone else on a shared computer never changes their portal.

Two guardians who share a device can carry one's press into the other's first sign-in. Display puts it right.

## 5. Where staff mark it

- A guardian's page (`/staff/parents/[id]`) gains a **Language** card: one tick, **They read Spanish**, and **Save the
  language**. Permission `Parents.ReadWrite`, the page's own.
- Adding a guardian has the same tick (`Roster.Family.ReadWrite`), so the welcome is Spanish from the first.
- The Parents list gains ticks (`DataTable`'s selection) to mark many guardians at once, with the same permission. The server
  checks every id again, leaves out anyone who chose for themself and says how many it left out, and writes one audit row for
  each guardian marked. Its mock and words go to the owner before L8 is built.
- Once the parent has chosen for themself the card is a line of words, and the server refuses a change.
- Where the portal noted a Spanish browser (section 4) the tick is on, with a line saying why. Staff can still change it.
- Taking the tick off clears the language. A Spanish browser is noted again at the next sign-in.
- Audit: `parent.language.mark` for staff, `parent.language.change` for a parent's save on Display and for a sign-in's save,
  each with before and after. The audit log stays in English.

## 6. How the words are kept

**Recommendation: a small module of the portal's own, and no new dependency.**

| | next-intl 4.17.4 | Our own module |
| --- | --- | --- |
| New dependency | Yes: 9 direct packages, among them a compiler and a file watcher | None |
| Next 16, React 19, no language in the address | Yes | Yes |
| Emails and pushes, with no visitor | Yes, through its core | Yes, the same function |
| A Spanish word that is missing | Shows its key, unless a fallback is set up | Doesn't compile |
| Words checked by a fluent person | Ours to add | Built in |
| Plurals, dates, lists | Included | `Intl`, already in Node and the browser |
| What we keep up | Its upgrades | About one file |

next-intl is a good library. It loses on the two things this work turns on: a missing word must stop the build, and an
unread money word must fall back by itself. With two languages and no language routes, little else of it would be used.

**The shape.** Each area has a words file (`src/words/<area>.ts`; a plugin's is `src/plugins/<key>/words.ts`). An entry holds
its English and Spanish together, with `{slots}` for values, a one and an other form where it counts, and named slots for a
link or an amount inside a sentence. A sentence is never built from pieces: `lead` and `tail` in `src/lib/due.ts` become
whole sentences. A third language can be added later; none is promised.

**Who says it.** A module shared by staff and parents returns which word and its values. The page, the action or the mail
says it in its reader's language, and staff pages always say English. A server action reads the language the same way a page
does. A client component gets the language by context and only the words it shows.

**Before words can move**, `STATE_WORDS` (`src/lib/forms/states.ts`) must stop being compared as text: four files test a form's
state by its English. The state becomes a key first.

**Formats fixed in English today** and shared with staff: `local-time.tsx`, `calendar-date.tsx`, `formatMoney()`,
`volunteer/clock.ts`, the calendar's views and the lists of names. Each takes the language; staff pass English.

## 7. How a word is known to be checked

- Each area of words is **ordinary**, **money**, **signing** or **sign-in**. The last three are **care** areas. A single
  word in an ordinary area can be marked care, and a care area has no exceptions.
  - Money: amounts, due dates of payments, invoices, buy-outs, the store's bag and checkout, refunds, who to ask.
  - Signing: forms, consent, signers, signed copies.
  - Sign-in: every page before sign-in, passwords, codes, passkeys, devices, sign-out, a change of sign-in email.
- A committed file for each area (`src/words/checked/<area>.json`) records a fingerprint of the English and the Spanish that
  the fluent person read. Change either and the word is unread again, with nobody having to remember.
- An unread care word is shown in English, marked `lang="en"`. Words that only make sense together switch together: the
  consent words, a whole email, a page's error with its heading.
- `pnpm words:unread` prints the unread words as one list, English beside Spanish, for the fluent person. `pnpm words:checked`
  stamps the ones they passed. The file says when, never who: the repository is public.
- For ordinary words a second fingerprint records which English the Spanish was written for. A test fails when the English
  changed and the Spanish didn't, until the Spanish is changed or the pair is confirmed as still right.
- `src/words/checked/` joins the reserved paths in `docs/agents/merge-policy.md`, so a stamp is always the owner's to merge.

**Signing consent.** `CONSENT_VERSION` is evidence of the words a parent agreed to. The Spanish text gets a version of its own
(such as `2026-11-16-es`). `hasConsent()` accepts the current version in either language, and the evidence names the one read.

## 8. Emails and pushes

There are 25 emails. One is for staff and stays English, so 24 get Spanish. The language is each recipient's: today a run
reads the club's words once and shares them, so the choice moves to each mail. A recipient with no saved language gets
English.

**Which words a Spanish reader gets:**

1. the club's Spanish, if it saved one that can still be used;
2. the club's English, if the club changed the English (decision 5), the whole mail, so no mail mixes the two;
3. the portal's Spanish, once read by the fluent person;
4. the portal's English.

**Staff, on an email's page** (`Settings.Emails.ReadWrite`): **English** and **Spanish** at the top (`?language=es`).

- The Spanish page has its own editor, preview, test and earlier versions. It opens on the portal's Spanish, with the club's
  English beside it where the club changed that. Field names stay in English in the editor.
- **Needs a look** is judged for each language, by the same check. The Emails list and Health name the language.
- When the English is saved after the Spanish, the Spanish page says so. Nothing is held back.

**The welcome line.** `checkTemplate()` needs every fixed part exactly once, so a new fixed part would set aside the welcome
words clubs have saved. The line therefore goes inside the existing part, `howToSignIn`, in each of its three forms. Clubs do
nothing. The Spanish welcome carries the same line in English.

**The mail itself** gains a `lang`. "Powered by Boosters Rocket" stays English. **Pushes** have one fixed line for each kind;
each gets its Spanish, by the person whose device it is.

## 9. Plugins and pages outside the portal

A plugin's parent words live in its folder, and its parent slots (tabs, Home cards, contact saved, calendar items, checkout)
answer in the language they are handed. A plugin that lacks Spanish doesn't compile.

| Outside page | What the portal can do | State |
| --- | --- | --- |
| Stripe Checkout | Send `locale`; today it sends none and Stripe follows the browser | Known |
| Documenso's signing screen | Send `language` with the options already in the frame's address | **Not verified**: whether `en` wins over a Spanish browser. Its code suggests not. Before L4 |
| QuickBooks' payment page | Say it may be in English | **Not verified**: whether it is ever in Spanish. Before L6 |
| Square's payment page | No language field found; a forum answer says it follows the store's location | **Not verified**. Before L6 |

If Documenso's screen can't be held to a language, its buttons follow the browser, and the page's line still stands. No word
goes to a translation service, from the portal or by hand.

## 10. Hidden until it opens

A row in `setting`, `language.open`, is read in one place: with none, everyone gets English, the switch, card, tick and Spanish
email page aren't drawn, their actions refuse, and nothing is saved at sign-in. No screen and no environment switch sets it.
The end-to-end seed and pull request previews write it, so the Spanish is walked and photographed as it is built. The row is
data, as `parts.in_use` is, so `src/` has no test-only branch.

The last slice removes the check. It can merge only when a test finds no unread care word and no parent file left to
translate.

## 11. What it changes underneath

| Kind | Change | Slice |
| --- | --- | --- |
| Database | `parent.language` (`en`, `es` or empty) and `parent.language_from` (`parent`, `staff`, `browser` or empty), both set or both empty | L1 |
| Database | `email_template_version.language`, `en` for every row there is; unique on email, language and number | L7 |
| Setting | `language.open`, gone again in L8 | L1 |
| Cookie | The device's language | L1 |
| Sign-in | The save at the finish and after the daily renewal; one more action before sign-in | L2 |
| Permissions | None new | |
| Dependencies | None | |

Both migrations only add, and the version of the portal before them still runs.

## 12. Slices, in order

Building starts once #204 is finished. Each slice is the owner's to merge.

| Slice | What it brings | Needs first |
| --- | --- | --- |
| **L1** | The words module, the order of section 3, the hidden setting, the first migration, dates and amounts, the frame, tabs and Display. The tab bar in Spanish at 320 wide and Larger text, where the draft labels run 27px past the edge | #204 finished; this spec merged |
| **L2** | Every page before sign-in, the switch, the save at sign-in | L1 |
| **L3** | Home, Family, Season; form states become keys | L1 |
| **L4** | Forms, consent, volunteering | L3; the Documenso answer |
| **L5** | Calendar and messages | L1 |
| **L6** | Payments, buy-outs, the store and its plugins | L3; the QuickBooks and Square answers |
| **L7** | Emails, pushes, the calendar feed, staff's Spanish words for an email, the second migration | L2 to L6, whose words the emails share |
| **L8** | The staff mark, on one guardian and on many at once, the welcome line, the offline and error pages, and opening it to parents | All of them; every care word read by the fluent person; the owner's walk through in Spanish; his yes to the mock of the Parents list's ticks |

The fluent person can read each slice's list as it merges, or all of it before L8. By a rough count there are 1,150 pieces
of text to move, before shared modules and plugins.

## 13. Tests that hold it

- **Missing Spanish** doesn't compile. **Bare English** in a parent file fails a scan, in the manner of
  `actions-as-buttons.test.ts`: it starts with a list of files still to do, which may only shrink, and L8 needs it empty.
- **Every parent page** is drawn a second time with each Spanish word wrapped in a mark, and any unmarked text that isn't
  seeded club or family text fails. Every parent email is made in Spanish the same way.
- **The English tests stay as they are.** With no choice and no Spanish browser the portal is English, and Playwright's
  browser asks for English.
- **While hidden**, a Spanish browser gets English, no switch, and actions that refuse.
- **Before sign-in**, an address on file whose owner reads Spanish, one who reads English and an unknown one get the same
  words from the same device.
- **The order** of section 3, a staff mark refused after a parent's own choice, and family B's person untouched by any value
  family A sends.
- **An unread care word** shows English marked `lang="en"`; changing its English makes it unread.
- **Emails:** the four steps of section 8, two recipients of one run in two languages, a saved club welcome still used once
  the line is added.
- One Spanish journey in a browser, sign-in to payment, with the accessibility check at 390.

## 14. What it costs from then on, and the documents it changes

**Every later pull request that changes parent words** brings the Spanish in the same entry: one sentence for one sentence.
The build stops without it. A changed layout is photographed in Spanish as well. Ordinary words wait for nobody. A care word
goes out in English at once, and in Spanish after the fluent person's next reading, so **that person stays needed**: with
nobody to read, new money, signing and sign-in words stay in English on Spanish pages. The pull request's copy list gains a
Spanish column.

**The build changes these documents**, each in the slice that makes it true:

- `PRODUCT.md`: Spanish readers, *usted*, the terms in both languages.
- `AGENTS.md`: the rule for new words, the checklists for pages, actions, emails and plugins, the row for the new document.
- `docs/agents/languages.md`, new: the module, checked words, the list of Spanish terms.
- `docs/agents/`: `owner-taste.md`, `sign-in.md`, `email-templates.md`, `push.md`, `forms.md`, `calendar.md`, `volunteering.md`,
  `messages.md`, `money.md`, `buyouts.md`, `store.md`, `app-records.md`, `database.md`, `ui.md`, `testing.md`, `tripwires.md`,
  `audit.md`, `merge-policy.md`.
- `docs/runbooks/health-warnings.md` and `before-the-first-family.md`; `docs/conformance.md`; the roadmap.
- `.claude/skills/ship-pr/SKILL.md` and `.claude/agents/design-review.md`: the Spanish column and pictures.

**Out of scope:** Spanish staff pages or setup, translating what a club writes, a third language, and finding the fluent
person.

## 15. Words for approval

"Read first" marks the words the fluent person reads before any parent sees them. English without **(new)** is what the
portal says today and doesn't change. A dash means there are no words in that language. The rest of the portal's Spanish
comes with its slice, listed the same way.

### On the mock's screens

| English | Spanish | Read first by the fluent person |
| --- | --- | --- |
| Home | Inicio |  |
| Calendar | Calendario |  |
| Forms | Formularios | signing |
| Payments | Pagos | money |
| Volunteer | Voluntarios |  |
| Family | Familia |  |
| Language **(new)** | Idioma |  |
| English **(new)** | English |  |
| Español **(new)** | Español |  |
| Sign in | Iniciar sesión | sign-in |
| Sign in with your email and password. On a new device, we'll ask for one more thing to be sure it's you. | Inicie sesión con su correo electrónico y su contraseña. En un dispositivo nuevo, le pediremos un dato más para confirmar que es usted. | sign-in |
| Email | Correo electrónico | sign-in |
| Password | Contraseña | sign-in |
| A passkey signs you in with your face, fingerprint or PIN instead of a password. | Una llave de acceso le permite entrar con su rostro, su huella o su PIN en lugar de una contraseña. | sign-in |
| Sign in with a passkey | Iniciar sesión con una llave de acceso | sign-in |
| Set up or reset my password | Crear o restablecer mi contraseña | sign-in |
| Board and staff sign in here | La directiva y el personal entran aquí | sign-in |
| Display | Pantalla |  |
| Make the portal easier to see and read, and choose what this device tells you. | Haga que el portal sea más fácil de ver y leer, y elija qué avisos recibe en este dispositivo. |  |
| Your students, guardians and contact details | Sus estudiantes, los tutores y sus datos de contacto |  |
| For the portal and its emails, on every device you sign in on. **(new)** | Para el portal y sus correos, en todos los dispositivos donde inicie sesión. |  |
| Save the language **(new)** | Guardar el idioma |  |
| Appearance | Apariencia |  |
| Light or dark background. | Fondo claro u oscuro. |  |
| Match my device | Igual que mi dispositivo |  |
| Follows your phone or computer | Como su teléfono o computadora |  |
| Light | Claro |  |
| Dark text on white | Texto oscuro sobre blanco |  |
| Dark | Oscuro |  |
| Light text on near-black | Texto claro sobre casi negro |  |
| Contrast | Contraste |  |
| High contrast gives stronger text and borders, and a thicker focus ring. | El contraste alto marca más el texto y los bordes, y resalta más lo que está seleccionado. |  |
| Uses your contrast setting | Usa su ajuste de contraste |  |
| Standard | Normal |  |
| High contrast | Contraste alto |  |
| Text size | Tamaño del texto |  |
| Your browser's own zoom works too. | También puede usar el zoom de su navegador. |  |
| Large | Grande |  |
| Larger | Más grande |  |
| Motion | Movimiento |  |
| Turn off movement and fades. | Quite los movimientos y las transiciones. |  |
| Reduce motion | Reducir el movimiento |  |
| Changes apply right away and are saved on this device. Sign in somewhere else and you can choose again there. | Estos cambios se aplican de inmediato y se guardan en este dispositivo. Si inicia sesión en otro, puede elegir de nuevo allí. |  |
| Signing out | Cerrar sesión | sign-in |
| On a shared or borrowed device, sign out when you're done. | En un dispositivo compartido o prestado, cierre la sesión cuando termine. | sign-in |
| Sign out | Cerrar sesión | sign-in |
| Step {n} of {of}: {name} | Paso {n} de {of}: {name} |  |
| See the whole season | Ver toda la temporada |  |
| To do | Por hacer |  |
| Pay | Pagar | money |
| Sign | Firmar | signing |
| Due {date}, in {n} days | Vence el {date}, en {n} días | money |
| Was due {date} | Venció el {date} | money |
| Invoice {n} | Factura {n} | money |
| Not signed yet | Falta firmar | signing |
| Coming up | Próximamente |  |
| {day}, {a} to {b} | {day}, de {a} a {b} |  |
| See the whole calendar | Ver todo el calendario |  |
| Rehearsal | Ensayo |  |
| For everyone | Para todos |  |
| Your students | Sus estudiantes |  |
| 1 thing left to do in {step} | Falta 1 cosa por hacer en {step} |  |
| {n} of {of} done | {n} de {of} completadas |  |
| Done | Completado |  |
| Total owed | Total por pagar | money |
| Owed now. From QuickBooks, as of {when}. | Por pagar ahora. Según QuickBooks, al {when} | money |
| Each invoice opens on QuickBooks' secure payment page. Need more time? Ask the treasurer. They're happy to work something out. | Cada factura se abre en la página de pago segura de QuickBooks, que puede estar en inglés. ¿Necesita más tiempo? Pregunte en la tesorería del club. Con gusto le ayudarán a buscar una solución. | money |
| Payments as of {when} | Pagos al {when} | money |
| See your payments | Ver sus pagos | money |
| Your details | Sus datos |  |
| How the club reaches you | Cómo se comunica el club con usted |  |
| Name | Nombre |  |
| Phone | Teléfono |  |
| You can change your phone, mailing address and sign-in email on your Family page. To change your name, ask the treasurer at {mail}. | Puede cambiar su teléfono, su dirección postal y el correo con el que inicia sesión en la página Familia. Para cambiar su nombre, escriba a la tesorería: {mail}. | sign-in |
| Update my details | Actualizar mis datos |  |
| Questions about a charge? Email {mail}. | ¿Preguntas sobre un cobro? Escriba a {mail}. | money |
| What your family owes the boosters, and what you've paid. | Lo que su familia tiene por pagar al club y lo que ya pagó. | money |
| Invoice date {date} | Fecha de la factura: {date} | money |
| Total | Total | money |
| Paid in the last 12 months | Pagado en los últimos 12 meses | money |
| Paid | Pagado | money |
| For {name} | Para {name} | signing |
| Back to Forms | Volver a Formularios | signing |
| This form | Este formulario | signing |
| — | Este formulario está en el idioma en que lo escribió el club. Si algo no le queda claro, pregunte al club antes de firmar. | signing |
| This page updates by itself once you've signed. If it doesn't, press the button below. | Esta página se actualiza sola cuando usted firma. Si no lo hace, presione el botón de abajo. | signing |
| Check whether it's signed | Comprobar si ya está firmado | signing |
| {name} (you) | {name} (usted) | signing |
| Hasn't signed yet | Aún no ha firmado | signing |
| They read Spanish **(new)** | — |  |
| The portal and its emails are then in Spanish for them, starting with the welcome. They can change this themselves on Display. **(new)** | — |  |
| They chose Spanish themselves, so only they can change it. **(new)** | — |  |
| The email's language **(new)** | — |  |
| Spanish **(new)** | — |  |
| The club changed this email's English words, so Spanish readers get those until you save Spanish words here. **(new)** | — |  |
| Save the Spanish email **(new)** | — |  |
| The test goes to {mail}, in Spanish, with the sample values. Saving changes the next "Please sign" email Spanish readers get. **(new)** | — |  |
| The club's English words **(new)** | — |  |
| What English readers get, and Spanish readers too until you save. **(new)** | — |  |
| Please sign: {form} | Falta su firma: {form} | signing |
| A friendly reminder: {form} for {who} still needs your signature. | Un recordatorio: {form}, para {who}, todavía necesita su firma. | signing |
| It's due {date}. | Vence el {date}. | signing |
| You can read and sign it here: {link} | Puede leerlo y firmarlo aquí: {link} | signing |
| If you've signed it in the last day or so, thank you, and you can ignore this email. | Si lo firmó hace poco, gracias. Puede ignorar este correo. | signing |

### Not drawn

| Where | English | Spanish | Read first by the fluent person |
| --- | --- | --- | --- |
| Read aloud: the main navigation | Main | Principal |  |
| Read aloud: the link on the initials | Your account and display settings | Su cuenta y los ajustes de pantalla |  |
| Read aloud: the signing screen | Sign: {form} | Firmar: {form} | signing |
| Staff, on a guardian whose browser is Spanish and who chose nothing | Their browser is in Spanish, so the portal and its emails are too. | — |  |
| Health, an email whose Spanish needs a look | {email}, in Spanish | — |  |
| Every welcome email, in English | — | ¿Prefiere leer en español? Abra el enlace y elija Español. | sign-in |
| The same, when the email has no link of its own | — | ¿Prefiere leer en español? Entre al portal y elija Español. | sign-in |
| Every welcome email, in Spanish | Prefer English? Open the link and choose English. | — | sign-in |
| Display, once the language is saved | Saved. The portal and its emails are now in English. | Guardado. El portal y sus correos ahora están en español. |  |
| Staff, once a mark is saved | Saved. The portal and its emails are now in Spanish for them. | — |  |
| Staff, once a mark is taken off | Saved. The portal and its emails follow their browser's language from their next sign-in. | — |  |
| Staff, where the parent chose English | They chose English themselves, so only they can change it. | — |  |
| An email's page, when the English changed after the Spanish | The English words were saved after these. Check that both still say the same. | — |  |
| The Emails list, beside each email | Spanish: Default · Spanish: Club's words · Spanish: Club's English words · Spanish: Needs a look | — |  |
| The offline page, under the English | You're offline | No tiene conexión |  |
| The offline page | The portal needs a connection to load. Check your Wi-Fi or mobile data, then try again. | El portal necesita conexión para abrirse. Revise su wifi o sus datos móviles e inténtelo de nuevo. |  |
| The offline page | Try again | Intentar de nuevo |  |

## 16. The owner's later answers

| # | Question | His answer (2026-12-22) |
| --- | --- | --- |
| 1 | When a parent never chose a language but their browser is Spanish, should their emails be Spanish too? | **Yes.** They can change it on Display |
| 2 | Should staff be able to mark many guardians at once, by ticks on the Parents list? | **Yes, include it**, in L8, with a mock for him first |
| 3 | May the Spanish welcome carry one English line, as the English one carries a Spanish line? | **Yes** |
