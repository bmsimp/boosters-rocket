// Loaded into the e2e server's process (--import, playwright.config.ts) and nowhere else: no browser test ever reaches
// Stripe. A call to api.stripe.com is answered here for the two reads of Stripe Tax that Store settings makes, by the
// made-up key it carries, "e2e_<settings>_<places>" (tests/e2e/stripe-screenshots.spec.ts), and fails for anything else.
const STRIPE = "https://api.stripe.com/";
const real = globalThis.fetch;

const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith(STRIPE)) return real(input, init);
  const key = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
  const [, settings, places] = /^e2e_([a-z]+)_([a-z]+)$/.exec(key) ?? [];
  const path = url.slice(STRIPE.length).split("?")[0];
  if (settings === "denied") return answer(403, { error: { type: "invalid_request_error" } });
  if (path === "v1/tax/settings" && (settings === "active" || settings === "pending")) return answer(200, { object: "tax.settings", status: settings });
  if (path === "v1/tax/registrations" && places) return answer(200, { object: "list", data: places === "some" ? [{ object: "tax.registration" }] : [], has_more: false });
  throw new Error("Stripe isn't reached from a browser test");
};
