import type { ReactNode } from "react";
import { requireParentPage } from "@/lib/guards";
import { myMore } from "@/lib/parents/more";
import { loadMySeason } from "@/lib/seasons/my-season";
import { partInUse } from "@/lib/settings/parts";
import { readyToPickUp } from "@/lib/store/my-store";
import { List, ListRow, PageHeader, StatusDot } from "@/app/components/ui";
import { moreMenu } from "@/app/components/parent-nav";
import { seasonStands } from "../season-parts";

export const metadata = { title: "More" };
export const dynamic = "force-dynamic";

/**
 * More on a phone (issue #511): the areas that aren't in the bar, a row each with one line saying where it stands. The same
 * entries as the menu under the bar from 840px (moreMenu()). Everything is read for the session's parent and family.
 */
export default async function MorePage() {
  const ctx = await requireParentPage("/more");
  const facts = await myMore(ctx.familyId, ctx.parentId);
  const [season, formsInUse, ready] = await Promise.all([facts.season ? loadMySeason(ctx) : null, partInUse("forms"), facts.store ? readyToPickUp(ctx.familyId) : 0]);
  const stands: Record<string, ReactNode> = {
    "/messages": "No new messages",
    "/forms": formsInUse ? "Forms to sign, and the ones you've signed" : "Coming soon",
    "/season": season ? seasonStands(season) : undefined,
    "/files": facts.files === 1 ? "1 file" : `${facts.files} files`,
    "/store": ready > 0 ? `${ready} ${ready === 1 ? "order" : "orders"} ready to pick up` : "Spirit wear, tickets and fundraisers",
    "/family": "Your students, guardians and contact details",
  };
  return (
    <main className="wrap single hub-page">
      <PageHeader title="More" />
      <List label="More">
        {moreMenu(facts).entries.map((e) => <ListRow key={e.href} href={e.href} title={e.label} meta={e.says ? <StatusDot tone="due" words={e.says} /> : stands[e.href]} />)}
      </List>
    </main>
  );
}
