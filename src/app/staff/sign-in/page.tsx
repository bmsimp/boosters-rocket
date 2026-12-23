import { redirect } from "next/navigation";
import { hasStaffSession } from "@/lib/auth/identity";
import { getClubSettings } from "@/lib/settings/club";
import { loadProviders } from "@/lib/auth/providers";
import { ClubBar } from "@/app/components/club-bar";
import { SignInButton } from "./sign-in-button";
import { Notice } from "@/app/components/notice";
import { portalSigninOn } from "@/lib/staff/signin/state";
import { env } from "@/env";
import { PasskeyButton } from "./passkey-button";
import { StaffDoor } from "./staff-door";
import { PoweredBy } from "@/app/components/powered-by";

export const metadata = { title: "Staff sign in" };

const UNFINISHED = "That sign-in didn't finish. Please try again.";

/**
 * `error` in the address marks a sign-in that didn't finish (src/lib/auth/staff-auth.ts). Only whether it is there
 * counts: its value is never shown or followed. Someone already signed in (the return address was loaded twice) goes on
 * to the staff home, whose own guard decides whether they may come in.
 */
export default async function StaffSignIn({ searchParams }: { searchParams: Promise<{ error?: string | string[] }> }) {
  const unfinished = (await searchParams).error !== undefined;
  if (unfinished && (await hasStaffSession())) redirect("/staff");
  const club = await getClubSettings();
  const [p, portal] = await Promise.all([loadProviders(), portalSigninOn()]);
  const ms = Boolean(p.staffMicrosoft), google = Boolean(p.staffGoogle);
  const ways = (
    <>
      <h1 className="page-title">Staff sign in</h1>
      <p className="lede">{portal ? "Sign in the way you set up with the boosters." : "Sign in with the account the boosters added you with."}</p>
      {unfinished && <Notice tone="problem">{UNFINISHED}</Notice>}
      {ms && <SignInButton provider="microsoft" label="Sign in with Microsoft" primary />}
      {google && <SignInButton provider="google" label="Sign in with Google" primary={!ms} />}
      {/* The portal's own origin (APP_URL's, no secret), where passkeys work. */}
      {portal && <PasskeyButton primary={!ms && !google} portalOrigin={new URL(env.APP_URL).origin} />}
      {!ms && !google && !portal && <Notice tone="info">No staff sign-in is set up yet.</Notice>}
    </>
  );
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      <main className="wrap signin">
        {portal ? <StaffDoor>{ways}</StaffDoor> : ways}
      </main>
      <footer className="signin-foot"><PoweredBy variant="color" /></footer>
    </>
  );
}
