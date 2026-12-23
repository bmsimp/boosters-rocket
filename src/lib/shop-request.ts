// The public shop's requests (src/app/shop) are marked on their way in by src/proxy.ts, so the root not-found page,
// which Next.js draws into every page's data whether it is shown or not, reads no session for one of them.

/** The request header that says so. A visitor who sends it themselves only gets the plain not-found page. */
export const SHOP_REQUEST_HEADER = "x-portal-shop";

/** An address of the public shop: `/shop` and everything under it. */
export const isShopPath = (pathname: string): boolean => pathname === "/shop" || pathname.startsWith("/shop/");
