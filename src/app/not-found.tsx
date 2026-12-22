import { headers } from "next/headers";
import { getParentState } from "@/lib/auth/identity";
import { SHOP_REQUEST_HEADER } from "@/lib/shop-request";
import { ParentFrame } from "./components/parent-frame";
import { NotFoundWords } from "./components/not-found-words";
import { PoweredBy } from "@/app/components/powered-by";

export const metadata = { title: "We can't find that page" };

/**
 * Every address with no page, and every page outside the parent pages that answers notFound() (the parent pages have
 * their own, src/app/(parent)/not-found.tsx, inside the frame their layout draws). A signed-in parent keeps the club bar and the
 * tabs around it; anyone else gets the plain page, which says nothing about who is signed in or what exists.
 * The words are true whatever the cause (a mistyped address, a link that is out of date, a check-in code staff have
 * made again, a page for something that has ended) and never say which.
 * Next.js draws this page into the data of every page, shown or not, so for the public shop, which reads no session
 * (src/app/shop/layout.tsx), it is the plain page without asking who is signed in.
 */
export default async function NotFound() {
  const state = (await headers()).has(SHOP_REQUEST_HEADER) ? null : await getParentState();
  const words = <NotFoundWords />;
  if (state?.status !== "ok") return <><main className="wrap signin">{words}</main><footer className="signin-foot"><PoweredBy /></footer></>;
  return <ParentFrame who={state.identity}><main className="wrap single">{words}</main></ParentFrame>;
}
