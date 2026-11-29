# What Boosters Rocket Connect needs for the Stripe store

The portal's side is built (slice P2 of `docs/superpowers/specs/2026-11-29-store-plugin-design.md`). The relay
(`bmsimp/boosters-rocket-connect`) is not changed by it. To connect a club's Stripe account through Boosters Rocket,
the relay needs:

1. **A Stripe Connect platform.** Boosters Rocket's Stripe account with Connect on, OAuth for Standard accounts, and the
   relay's callback (`https://connect.boostersrocket.app/v1/stripe/connect/callback`) as its redirect URI. The relay
   holds the platform's live secret key and its `ca_` client id; the portal never sees either.
2. **Three signed routes**, signed and checked exactly as today's (BRC1, the portal's registered Ed25519 key, the clock
   window and the nonce), under the portal's existing registration: one registration per portal, whatever it connects.
   - `POST /v1/stripe/connect/start` with `{ "portal_state": "<43 url-safe characters>" }`. Answers 200
     `{ "url": "<relay origin>/v1/stripe/connect/go/<ticket>" }` (a ticket of 16 to 200 url-safe characters, one use,
     about 10 minutes). The go address sends the browser to
     `https://connect.stripe.com/oauth/authorize?response_type=code&client_id=<ca_…>&scope=read_write&state=<the relay's own state>&redirect_uri=<its callback>`.
   - Its callback exchanges Stripe's `code` at `https://connect.stripe.com/oauth/token` (`grant_type=authorization_code`,
     with the platform's secret key), keeps the answer for one redemption of about 2 minutes, and sends the browser to
     `<the portal's registered address>/api/stripe/callback?code=<redemption code>&state=<portal_state>`, or
     `?error=access_denied&state=<portal_state>` when the Admin cancelled at Stripe.
   - `POST /v1/stripe/connect/redeem` with `{ "code": "<redemption code>" }`. Answers 200 once, for the portal that
     started it: `{ "portal_state", "stripe_user_id": "acct_…", "access_token": "sk_live_…", "livemode": true }`;
     400 `{ "error": "invalid_code" }` for anything else. The portal checks the state, the key's mode against
     `livemode`, and that the key opens that account (`GET /v1/account`).
   - `POST /v1/stripe/deauthorize` with `{ "stripe_user_id": "acct_…" }`, on Disconnect: the relay calls
     `https://connect.stripe.com/oauth/deauthorize` with its client id. Answers 200 `{ "status": "ok" }`. Best effort.
3. **No webhooks at the relay.** The portal makes its own webhook endpoint on the club's account with the account's
   key (`POST /v1/webhook_endpoints`, to `/api/store/webhook/stripe`), so Stripe's notices go straight to the portal
   and the platform's Connect webhooks aren't needed.
4. **Nothing kept.** The relay stores no access token after the redemption, as it keeps no QuickBooks token.

Live mode only, through the relay: a club tries Stripe in test mode with its own `sk_test_` key.
