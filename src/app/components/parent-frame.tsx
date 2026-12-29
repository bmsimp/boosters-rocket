import type { ParentIdentity } from "@/lib/auth/resolve";
import { getClubSettings } from "@/lib/settings/club";
import { myFamilyNames } from "@/lib/parents/my-family-names";
import { ClubBar, PageStart, initials } from "./club-bar";
import { ParentTabs } from "./parent-tabs";
import { moreMenu, parentNav } from "./parent-nav";
import { myMore } from "@/lib/parents/more";
import { pluginsOn } from "@/plugins";
import { PoweredBy } from "./powered-by";
import { LinkButton } from "@/app/components/ui";

/**
 * What surrounds every parent page: the club bar, the Switch family line for a person in more than one family, the
 * footer (the treasurer's address, and the "Powered by Boosters Rocket" badge) and the tabs: the core's, with those the
 * plugins that are on bring (Payments, while QuickBooks is on), then More, whose entries and count are read for the session's own family and parent. The parent layout and the not-found page both draw it, from the session's own identity.
 * Only the family being viewed is named, from the app's own record through the session's guardian row: the others are
 * listed on the chooser.
 */
export async function ParentFrame({ who, children }: { who: Pick<ParentIdentity, "name" | "parentId" | "guardianId" | "familyId" | "families">; children: React.ReactNode }) {
  const many = who.families.length > 1;
  const mine = initials(who.name);
  const [club, names, on, facts] = await Promise.all([getClubSettings(), many ? myFamilyNames(who.parentId, who.families.map((f) => f.guardianId)) : null, pluginsOn(), myMore(who.familyId, who.parentId)]);
  const nav = parentNav(on.flatMap((p) => p.slots["parent.tabs"] ?? [])), more = moreMenu(facts);
  return (
    <>
      {/* The link's name starts with the initials it shows, so a person who says what they see ("click ZQ") reaches it (WCAG 2.5.3). */}
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={nav} more={more}
        account={{ href: "/display", initials: mine, label: `${mine}: Your account and display settings, ${who.name}` }} />
      {names && (
        <p className="wrap switch-family">Viewing {names.get(who.guardianId)}. <LinkButton plain variant="outlined" size="sm" href="/choose-family">Switch family</LinkButton></p>
      )}
      <PageStart />
      {children}
      <footer className="wrap">
        {/* About a charge: only while the club keeps its books in the portal (stage 5's slice P4). */}
        {club.treasurerEmail && on.some((p) => p.kind === "accounting") && <p>Questions about a charge? Email <a href={`mailto:${club.treasurerEmail}`}>{club.treasurerEmail}</a>.</p>}
        <PoweredBy />
      </footer>
      <ParentTabs tabs={nav} more={{ count: more.count, words: more.words }} />
    </>
  );
}
