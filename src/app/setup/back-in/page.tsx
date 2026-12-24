import { notFound, redirect } from "next/navigation";
import { getSetupState } from "@/lib/setup/state";
import { hasSetupSession } from "@/lib/setup/session";
import { backInOffered } from "@/lib/staff/signin/back-in";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { BackIn } from "./back-in-form";

export const metadata = { title: COPY.backInTitle };
export const dynamic = "force-dynamic";

/**
 * "Get an Admin back in" (the staff sign-in spec, section 5), from a setup reopened on the server. Its guard is setup's:
 * not found once setup is finished, and only a browser that has entered the setup code sees it. It needs neither mail nor
 * Microsoft or Google. With portal sign-in off, or no Admin yet, there is nobody to let back in, so it goes to setup.
 */
export default async function BackInPage() {
  if ((await getSetupState()).status !== "open") notFound();
  if (!(await hasSetupSession()) || !(await backInOffered())) redirect("/setup");
  return <main className="wrap signin setup-page"><BackIn /></main>;
}
