// The link to one order bought in the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 5):
// the order's id and a signature only this portal can make, so nothing is stored for one and no order is found by
// guessing its id. The signature is made for this one use: no other link's token is ever taken for one. A new
// BETTER_AUTH_SECRET ends every link made before it. A link is never put in an audit row, a log or an error. It asks the
// database nothing. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/env";

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const LINK = new RegExp(`^(${ID})\\.([A-Za-z0-9_-]{43})$`);
const sign = (orderId: string): Buffer => createHmac("sha256", env.BETTER_AUTH_SECRET).update("public-shop:order:").update(orderId).digest();

/** The order's page, as a path on this portal. */
export const shopOrderPath = (orderId: string): string => `/shop/order/${orderId}.${sign(orderId).toString("base64url")}`;

/** Which order a link names, or null for anything this portal didn't sign for this use. The order may be gone from view all the same (shopOrderAt()). */
export function orderOfLink(link: unknown): string | null {
  const m = typeof link === "string" ? LINK.exec(link) : null;
  if (!m) return null;
  const given = Buffer.from(m[2]!, "base64url"), right = sign(m[1]!);
  return given.length === right.length && timingSafeEqual(given, right) ? m[1]! : null;
}

/** What Check again's limit counts under: keyed, so no count names an order or holds its link. */
export const shopOrderSubject = (orderId: string): string => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`public-shop:check:${orderId}`).digest("hex");
