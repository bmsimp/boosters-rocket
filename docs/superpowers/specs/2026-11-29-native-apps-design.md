# Native apps — design

**Status:** approved by the owner on 2026-11-29, with his answers in section 7. Web Push (section 6) is being built.
**Asked for by:** the owner, 2026-11-16 ("Later, if wanted" in the roadmap): the portal on iOS and Android, one day
as branded native apps per club.

The idea in one line: make the installed web app as good as a phone allows first, with notifications that need no
account from anyone, and only then, if still wanted, one shared Boosters Rocket app in the stores, never one per club.

## 1. What the installed web app gives today

- **Install.** Every portal serves its own manifest and icons, built per request from the club's name, short name and
  color, with no hostname (`src/lib/pwa/manifest.ts`, `icons.ts`). The home-screen icon and name are the club's, not
  ours, on both phones. `InstallHint` says how: Chromium's own install prompt where it offers one; on an iPhone,
  Share then Add to Home Screen; inside Mail or Facebook on an iPhone, "open this in Safari first".
- **Frame.** It opens standalone, in the look's own theme color, with safe areas handled (`booster.css` section 7).
- **Offline.** `public/sw.js` stores `/offline.html` and nothing else, and answers only a failed page load with it.
- **Freshness.** `RefreshOnResume` reloads a page left open too long; every update reaches every phone the moment the
  club upgrades its server. No store, no review, no version skew.
- **Sign-in.** Cookie sessions, a parent's 90 days renewed by use; passkeys work in the installed app.

## 2. What it lacks

| Need | iOS (installed from Safari) | Android (installed from Chrome) |
|---|---|---|
| **Notifications** | Web Push works since iOS 16.4, but only for an app on the home screen, and only after a press asks for it. Not built. | Web Push works, in the browser or installed. Not built. |
| **Install flow** | No install prompt exists: Share, then Add to Home Screen, by hand. Inside another app's browser there is no way at all. | Chrome's prompt, which the hint already uses. |
| **Deep links** | None: a link or a scanned QR code always opens Safari, never the installed app. Only a native app can claim links (universal links). | An installed Chrome app usually opens links to its own site. |
| **Camera for check-in** | The camera app opens the shift's code in Safari (the owner's decision of 2026-11-16). An in-app scanner would need a library (Safari has no barcode reader built in). | The same, though Chrome has a built-in barcode reader. |

The one gap a web app can't close on iOS is deep links. Everything else is ours to build.

## 3. The three paths

**(a) Improve the web app.** Web Push, sent by each portal straight to Apple's and Google's push services with its own
keys (VAPID), made at setup like the portal's other keys. No developer account, no relay, nothing for a club to
sign up for. A clearer install offer, and a short "turn on notifications" step after install. An in-app QR scanner
only if the owner raises it from the 2026-11-16 decision.

**(b) A thin native shell** (Capacitor) around the hosted portal's own pages, with native push, link capture and a
native scanner. Two ways to ship it:

- **(b1) One app per club**, built from a kit. Apple's guideline 4.2.6 rejects apps made from a template or an app
  service unless the content's own provider submits them, and 4.3 rejects many near-identical apps. So each club
  would need its own Apple account ($99 a year; an organization needs a D-U-N-S number; nonprofits can ask for the
  fee to be waived) and Google Play account ($25), its own review, and its own yearly upkeep. That is the opposite
  of rule 8.
- **(b2) One shared Boosters Rocket app** that picks the club. 4.2.6 names this as the accepted model ("a single
  binary to host all client content in an aggregated or picker model"). We own the accounts and pass review once
  per release; a parent installs "Boosters Rocket", then opens their club's link or types their portal's address.

**(c) A full native app**: every screen built twice more, plus an API the portal doesn't have (it renders its pages
on the server with cookie sessions), kept in step with every club's version. Months of work, and every feature
three times after. Not considered further.

| | (a) Web app | (b1) Shell per club | (b2) Shared shell | (c) Full native |
|---|---|---|---|---|
| Our cost | 3 or 4 slices | (b2) plus a build kit and per-club support | 8 to 12 slices, a new repo, and yearly OS updates | a second product |
| Club's cost | nothing | two developer accounts, a D-U-N-S number, a review each release | nothing | nothing |
| Store risk | none | high (4.2.6, 4.3) | moderate (4.2, below) | low |
| Accounts | none | the club's | ours | ours |
| Home-screen icon | the club's | the club's | ours; the club leads inside | ours |
| Updates | with the server, at once | the club's store release; the pages with the server | shell rarely; the pages with the server | every change a store release, out of step with self-hosted servers |
| Notifications | Web Push, no accounts | the club's push keys | our push keys, through a relay we run | our relay |
| Deep links on iOS | no | yes | only on a link domain we own (section 4) | same as (b2) |

**Apple's 4.2, "minimum functionality".** A site in a web view is rejected as "a repackaged website". A shell passes
when it does what the site can't: native push, links that open the app, a native scanner for check-in, the club
picker, sign-in with Face ID. (b2) would ship with all of those from its first release, and with a demo club for the
reviewer to sign in to (review refuses an app it can't get into). Rejection stays possible; we'd know at the first
submission, before any club depends on it.

**Payments.** Parents pay on QuickBooks' own page for real-world dues, which Apple's and Google's rules allow outside
their in-app purchase; the shell must open it in the system browser, as the portal does today.

## 4. What (b2) would need from the portal and from us

- **Link capture.** An app lists the domains it opens in its build (Apple's associated domains, Android's intent
  filters); a new club's own domain would need a new store release. So links would go through one domain we own
  (`links.boostersrocket.com/<club>/…`): the app opens them, and without the app the domain redirects to the club's
  portal. QR codes and emails would carry that address, so check-in would depend on a service of ours, as the
  Connect relay does for QuickBooks. Each portal also serves `/.well-known/` files for its own domain, for a club
  that doesn't want the detour.
- **Push.** Apple's and Google's push keys belong to the app's owner, so a self-hosted portal would send through a
  relay we run, signed by the portal's own key, as Connect's calls are.
- **A handshake.** The shell asks the portal which version it is and what it supports, so an older server still opens.
- **A store presence.** A Boosters Rocket organization for both accounts, a privacy label, a demo club, a support page.

## 5. Privacy: the rules that must hold on every path

- **Nothing family-specific is cached.** The service worker still stores only `/offline.html`. A shell adds no web
  cache, no offline copies and no storage beyond its cookie jar; signing out clears it.
- **A push carries no family data.** Lock screens are read by anyone. The words are club-wide only ("New message from
  FZN Band Boosters", "A form is waiting for you"), or none; pressing it opens the page, which reads with the session.
  No amounts, no student names, no message text.
- **Subscriptions are the device's.** A push subscription is held against the person's sign-in on that device, and
  goes when they sign out, when the device is removed, and when an Admin resets their sign-in.
- **The service worker's one job grows by one.** Web Push needs a `push` handler (show the notification) and a
  `notificationclick` handler (open the page). Neither stores anything; `tests/unit/pwa-static.test.ts` and
  `tests/e2e/pwa.spec.ts` would be widened to allow exactly those two and nothing else. This changes a rule in
  `AGENTS.md`, so it is the owner's call (question 1).
- **A relay sees only what it must.** A push relay sees the device token and the club-wide words; the link domain sees
  the address. The check-in code is a secret of 192 bits, so the link domain would forward it without logging it.
- **The portal stays whole without any of this.** Mail keeps saying everything the push says, for anyone who turns
  notifications off or never installs.

## 6. Recommendation and first step

**Path (a) now, and (b2) later only if the owner still wants store apps once (a) is in families' hands.** (a) gives
notifications on both phones with nothing for a club to set up, keeps the club's own icon on the home screen, and
leaves the privacy rules nearly as they are. (b1) puts accounts, reviews and fees on volunteers, which rule 8 rules
out. (b2) is the only store path that fits rule 8, at the price of a service we run for every club and our icon on
the home screen; it buys link capture on iPhones, the one thing (a) can't.

**First step: Web Push, all three kinds at once** (the owner's answer 2): club messages, due-date reminders and shift
reminders ship together. The portal makes its VAPID keys at install and keeps them as secrets that never reach the
browser; a parent turns notifications on for this device on the Display page, with a choice per kind (Messages, Due
dates, Shifts); each push goes from the path that already sends that mail, through a queue with backoff, and carries
a short club-wide line and a link to a portal page, which a press opens. The library is `web-push` (MIT-compatible
MPL-2.0, Node only), pinned exactly at 3.6.7: 4.0.0 came out on 2026-11-06, ships no types and has had no time to
settle.

## 7. The owner's answers (2026-11-29)

1. The service worker may gain a `push` handler and a `notificationclick` handler that store nothing; it still
   caches only `/offline.html`. `AGENTS.md`'s rule and `tests/unit/pwa-static.test.ts` change to match, with the build.
2. Changed: all notifications at once. Club messages, due-date reminders and shift reminders ship together.
3. Yes: one shared store app (b2), but later, only after the web app work ships.
4. So per-club store apps (b1) are ruled out.
5. Yes: the phone's camera stays the way to check in; no in-app scanner.
