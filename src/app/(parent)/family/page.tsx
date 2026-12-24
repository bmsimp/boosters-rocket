import { requireParentPage } from "@/lib/guards";
import { canChangeMyEmail } from "@/lib/parents/email-change";
import { hasAuthenticator } from "@/lib/parents/authenticator";
import { hasPasskey } from "@/lib/parents/passkeys";
import { myAccountsInUse } from "@/lib/parents/connected-accounts";
import { waysIn } from "@/lib/parents/ways-in";
import { SIGNIN_SETTINGS_COPY, howYouSignIn, withoutPassword } from "@/lib/parents/signin-settings-copy";
import { myGuardianRequests } from "@/lib/parents/guardian-requests";
import { getParentSettings } from "@/lib/parents/settings";
import { loadMyFamily } from "@/lib/parents/my-family";
import { myFamilyNames } from "@/lib/parents/my-family-names";
import { myHealthRows } from "@/lib/student-health/my-health";
import { myLent } from "@/lib/lent/my-lent";
import { getClubSettings } from "@/lib/settings/club";
import { Card, KeyValue, LinkButton, PageHeader } from "../../components/ui";
import { GuardianAsks } from "./guardian-asks";
import { DetailsBox, LentBoxes, NotSetUpBox, StudentHealthBoxes, StudentsBox } from "../family-boxes";

export const metadata = { title: "Family" };

const AND = new Intl.ListFormat("en-US", { style: "long", type: "conjunction" });

/**
 * Family: the family's name, its students (a List), what they were lent by the club and the school, the parent's own details, asking for another guardian, the families they can switch between
 * (each named, choice 10 of the runbook's choices to confirm, decided 2026-12-08), and their account with the way to
 * their sign-in settings. Each region is a Card; nothing is a card inside a card.
 */
export default async function FamilyPage() {
  const ctx = await requireParentPage("/family");
  const many = ctx.families.length > 1;
  // The person's own families come from the session (their open guardian rows), never from the page, and each is named
  // from the app's own record through the person's own row (myFamilyNames()), the way the chooser names them.
  const [family, club, ownEmail, app, passkey, settings, asks, names, health, accounts, ways, lent] = await Promise.all([loadMyFamily(ctx), getClubSettings(), canChangeMyEmail(ctx), hasAuthenticator(ctx.parentId),
    hasPasskey(ctx.parentId), getParentSettings(), myGuardianRequests({ familyId: ctx.familyId, parentId: ctx.parentId }), many ? myFamilyNames(ctx.parentId, ctx.families.map((f) => f.guardianId)) : null, myHealthRows(ctx.familyId), myAccountsInUse(ctx.parentId), waysIn(ctx.parentId), myLent(ctx.familyId)]);
  const how = { app, passkey, strict: settings.level === "strict", accounts };
  const without = ways.password ? null : withoutPassword({ ...how, passkey: ways.passkey });
  const others = names ? ctx.families.filter((f) => f.guardianId !== ctx.guardianId).map((f) => names.get(f.guardianId)).filter((n): n is string => !!n) : [];
  return (
    <main className="wrap single family-page">
      <PageHeader title={family ? family.name : "Your family"} />
      {family ? (
        <>
          {health?.length ? <StudentHealthBoxes rows={health} /> : family.students && <StudentsBox students={family.students} />}
          <LentBoxes rows={lent} />
          <DetailsBox who={family.me} treasurerEmail={club.treasurerEmail} ownEmail={ownEmail && "below"} showEmail={false} />
          {/* This person's own asks alone: never the family's other guardians, nor that another of them asked. */}
          <Card className="guardian-asks" title="Add another guardian" titleId="ask-h" description="Another parent or guardian can have their own sign-in. The club checks each request first.">
            <GuardianAsks familyName={family.name} clubEmail={club.treasurerEmail}
              asks={asks.map((a) => ({ id: a.id, name: a.name, state: a.state, askedAt: a.askedAt.toISOString() }))} />
          </Card>
        </>
      ) : <NotSetUpBox treasurerEmail={club.treasurerEmail} />}
      {names && (
        // Names as text only: nothing of the other families but their names.
        <Card title="Your families" titleId="fams-h" actions={<LinkButton plain variant="outlined" href="/choose-family">Switch family</LinkButton>}>
          <p>You&apos;re looking at {names.get(ctx.guardianId)} now.{others.length > 0 && <> You&apos;re also a guardian in {AND.format(others)}.</>}</p>
        </Card>
      )}
      {/* No id in either link: each page takes whose sign-in it is from the session. */}
      <Card title="Your account" titleId="acct-h" description="How you sign in to the portal"
        actions={<>
          <LinkButton variant="outlined" href="/family/sign-in">Sign-in settings</LinkButton>
          {ownEmail && <LinkButton variant="outlined" href="/family/email">Change my sign-in email</LinkButton>}
        </>}>
        {/* The sign-in email is shown here, once on the page, beside how it is used; the name only when Your details isn't shown. */}
        <KeyValue items={[!family && { key: "name", label: "Name", value: ctx.name }, { key: "email", label: "Email", value: ctx.email }]} />
        {/* How they sign in: their passkey (since SI-7b), on a new device the code from their authenticator app (since SI-6b), or the code we email; at Strict, every time (SI-10b); and a connected Google or Microsoft account they can use. */}
        <p className="help">{ways.password ? howYouSignIn(how).how : without?.how ?? SIGNIN_SETTINGS_COPY.howNoPassword}</p>
      </Card>
    </main>
  );
}
