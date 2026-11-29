/**
 * Where Stripe's API is. A function so integration tests can replace it (vi.mock) with the Stripe stub
 * (tests/helpers/stripe-stub.ts), as qboEndpoints() is replaced with the Intuit stub; the app has no other switch.
 */
export function stripeApiBase(): string { return "https://api.stripe.com"; }
