import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/env";
import { setupStatusCached } from "@/lib/setup/state";
import { SHOP_REQUEST_HEADER, isShopPath } from "@/lib/shop-request";

/**
 * While setup is open, every page goes to /setup. Not matched, so never redirected: API routes (health, sign-in
 * callbacks), and what a phone fetches to install the portal or to show it offline: the manifest, the icons
 * (/icons/*.png), the service worker (/sw.js) and the offline page. A redirect there would hand the browser the setup
 * page in place of a manifest, and leave the service worker without its offline page (public/sw.js refuses a redirect).
 * A request for the public shop is marked, so the root not-found page reads no session for it (src/lib/shop-request.ts).
 */
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname === "/setup" || pathname.startsWith("/setup/")) return NextResponse.next();
  if ((await setupStatusCached()) === "open") return NextResponse.redirect(new URL("/setup", env.APP_URL));
  if (isShopPath(pathname)) {
    const headers = new Headers(req.headers);
    headers.set(SHOP_REQUEST_HEADER, "1");
    return NextResponse.next({ request: { headers } });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api/|_next/|favicon\\.ico|manifest\\.webmanifest$|offline\\.html$|.*\\.(?:png|svg|ico|webp|jpg|css|js|woff2?|txt)$).*)"],
};
