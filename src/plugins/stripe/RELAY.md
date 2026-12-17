# What Boosters Rocket Connect does for the Stripe store

The portal's side is slice P2 of `docs/superpowers/specs/2026-11-29-store-plugin-design.md`. The relay's side is built
and merged in its own repository (`bmsimp/boosters-rocket-connect`, 2026-12-05); its `SPEC.md`, section 12 (Stripe
through the relay), is the source of truth. What follows is what the portal relies on.

1. **A Stripe Connect platform.** Boosters Rocket's Stripe account, with Connect on, OAuth for Standard accounts, and the
   relay's callback (`https://connect.boostersrocket.app/v1/stripe/connect/callback`) as its redirect URI. The relay
   holds the platform's `ca_` client id and a live restricted key with Connect OAuth: Write and nothing else; the portal
   never sees either.
2. **Three signed routes**, signed and checked exactly as the QuickBooks routes are (BRC1, the portal's registered
   Ed25519 key, the clock window and the nonce), under the portal's existing registration: one registration per portal,
   whatever it connects.
   - `POST /v1/stripe/connect/start` with `{ "portal_state": "<43 url-safe characters>" }`, for a portal registered for
     production. Answers 200 `{ "url": "<relay origin>/v1/stripe/connect/go/<ticket>" }` (a ticket of 16 to 200
     url-safe characters, one use, about 10 minutes). The go address sends the browser to
     `https://connect.stripe.com/oauth/authorize?response_type=code&client_id=<ca_…>&scope=read_write&state=<the relay's own state>&redirect_uri=<its callback>`.
   - Its callback checks the state and the browser, exchanges Stripe's `code` at `https://connect.stripe.com/oauth/token`
     (`grant_type=authorization_code`, the platform's key as the bearer), checks the answer (an `acct_` id, a key whose
     mode is the `livemode` it says), drops Stripe's refresh token, holds the rest sealed for one redemption of about
     2 minutes, records that this portal holds the account, and sends the browser to
     `<the portal's registered address>/api/stripe/callback?code=<redemption code>&state=<portal_state>`, or
     `?error=access_denied&state=<portal_state>` when the Admin cancelled at Stripe, or `?error=stripe&state=...` when
     Stripe refused the code.
   - `POST /v1/stripe/connect/redeem` with `{ "code": "<redemption code>" }`. Answers 200 once, for the portal that
     started it: `{ "portal_state", "stripe_user_id": "acct_…", "access_token": "sk_live_…", "livemode": true }`;
     400 `{ "error": "invalid_code" }` for anything else. The portal checks the state, the key's mode against
     `livemode`, and that the key opens that account (`GET /v1/account`).
   - `POST /v1/stripe/deauthorize` with `{ "stripe_user_id": "acct_…" }`, on Disconnect. Only a portal holding the
     account may: the relay drops its hold and, when no other portal holds it, calls
     `https://connect.stripe.com/oauth/deauthorize` with its client id. Answers 200 `{ "status": "ok" }` only when
     Stripe confirmed it, `{ "status": "not_confirmed" }` otherwise. Best effort: the portal forgets the key either way.
3. **No webhooks at the relay.** The portal makes its own webhook endpoint on the club's account with the account's
   key (`POST /v1/webhook_endpoints`, to `/api/store/webhook/stripe`), so Stripe's notices go straight to the portal
   and the platform's Connect webhooks aren't needed.
4. **Nothing kept.** The relay keeps no access token after the redemption and never keeps Stripe's refresh token, as
   it keeps no QuickBooks token.

Live mode only, through the relay: a club tries Stripe in test mode with its own `sk_test_` key.

**Stripe's OAuth token is deprecated.** Stripe's OAuth reference marks the `access_token` from `/oauth/token`
"(Deprecated)", recommends the `Stripe-Account` header with the platform's key instead, and says OAuth isn't
recommended for new Connect platforms (https://docs.stripe.com/connect/oauth-reference,
https://docs.stripe.com/connect/oauth-standard-accounts). Connect Stripe through the relay depends on that token; the
club's own key does not. Stripe's long-term way is decided in
[#236](https://github.com/bmsimp/boosters-rocket/issues/236).
