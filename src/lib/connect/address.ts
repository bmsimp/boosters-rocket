import { env } from "@/env";

/**
 * Where Boosters Rocket Connect, the relay, lives: QBO_RELAY_URL, an origin with no trailing slash (src/env.ts; the name
 * is older than the move of the registration into the core, and every service the relay connects reads it). A function
 * so integration tests can replace it (vi.mock) with the fake relay, as qboEndpoints() is replaced with the Intuit stub;
 * the app has no other switch.
 */
export function connectRelayUrl(): string { return env.QBO_RELAY_URL; }
