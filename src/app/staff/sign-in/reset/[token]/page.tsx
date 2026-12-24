import { getClubSettings } from "@/lib/settings/club";
import { hashStaffLink, isStaffLinkToken, staffResetVerdict } from "@/lib/staff/signin/links";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { ClubBar } from "@/app/components/club-bar";
import { PoweredBy } from "@/app/components/powered-by";
import { StaffReset } from "./reset-form";

// The token is in the address, so it must never be sent on as a referrer: the answer's own header says so too (next.config.ts).
export const metadata = { title: COPY.resetTitle, referrer: "no-referrer" as const };
// Each open looks the link up again, and is sent no-store.
export const dynamic = "force-dynamic";

/**
 * The page a staff password reset link opens (the staff sign-in spec, section 5). No session: the link is the guard.
 * Opening it changes nothing: it asks staffResetVerdict(), which writes nothing, and shows the form, or one message that
 * the link can't be used, the same for every reason. It names nobody.
 */
export default async function StaffResetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [club, verdict] = await Promise.all([getClubSettings(), staffResetVerdict(isStaffLinkToken(token) ? hashStaffLink(token, "reset") : null)]);
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      <main className="wrap signin">
        <StaffReset token={token} usable={verdict.ok} />
      </main>
      <footer className="signin-foot"><PoweredBy variant="color" /></footer>
    </>
  );
}
