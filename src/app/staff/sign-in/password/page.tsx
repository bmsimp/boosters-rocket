import { redirect } from "next/navigation";
import { getClubSettings } from "@/lib/settings/club";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { portalSigninOn } from "@/lib/staff/signin/state";
import { ClubBar } from "@/app/components/club-bar";
import { PoweredBy } from "@/app/components/powered-by";
import { StaffResetAsk } from "./ask-form";
import { BackButton } from "@/app/components/ui";

export const metadata = { title: COPY.askTitle };
export const dynamic = "force-dynamic";

/**
 * "Reset my password", from Staff sign in (the staff sign-in spec, section 5). No session and no token: its guard is its
 * action's limits and its one answer. Opening it writes nothing and shows nothing about anyone. While portal sign-in is
 * off nobody has a password here, so it goes back to Staff sign in.
 */
export default async function StaffResetAskPage() {
  if (!(await portalSigninOn())) redirect("/staff/sign-in");
  const club = await getClubSettings();
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      <main className="wrap signin">
        <BackButton plain href="/staff/sign-in" label={COPY.backToSignIn} />
        <h1 className="page-title">{COPY.askTitle}</h1>
        <StaffResetAsk />
      </main>
      <footer className="signin-foot"><PoweredBy variant="color" /></footer>
    </>
  );
}
