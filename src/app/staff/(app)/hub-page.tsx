import { redirect } from "next/navigation";
import type { StaffCtx } from "@/lib/guards";
import { List, ListRow, PageHeader } from "@/app/components/ui";
import { staffEntries } from "./staff-entries";
import { groupLinks, pluginAbout } from "./staff-menu";

/** What each of the core's pages of a hub is for, in one line under its name (a plugin's page brings its own). */
const ABOUT: Record<string, string> = {
  "/staff/roster": "Every family and member, their students and guardians, and what can be changed.",
  "/staff/parents": "Everyone who can sign in, or once could, and their families.",
  "/staff/groups": "Groups of students, for events, requirements, messages and files.",
  "/staff/roster/requests": "Parents asking the club to add another guardian.",
  "/staff/messages": "News for every family or for chosen groups, read in the portal.",
  "/staff/files": "The handbook and other papers, for every family or for chosen groups.",
  "/staff/seasons": "The season's steps and what each asks of families.",
  "/staff/seasons/progress": "Where each family stands, and the ticks staff make.",
  "/staff/forms": "Who has signed each form, and the evidence.",
  "/staff/calendar": "The club's practices, games and meetings on families' calendars.",
  "/staff/volunteer": "Events, shifts and who signed up.",
  "/staff/volunteer/credit": "Each family's volunteer credit, and credit added by the club.",
};

/**
 * A group's hub (the phone's tab bar opens it): its pages the person may open, each a row that leads to it, built from
 * the same menu as the bar (groupLinks()). It reads nothing but the person's permissions, so it is not audited, and
 * shows nothing they couldn't reach from the menu; someone with no page in the group is refused, as the menu would not
 * offer it. A plugin's pages are on it only while the plugin is on.
 */
export async function HubPage({ ctx, label, lede }: { ctx: StaffCtx; label: string; lede: string }) {
  const plugin = await staffEntries(ctx.staffUserId);
  const links = groupLinks(ctx.effective, label, plugin);
  if (links.length === 0) redirect("/refused");
  const about = { ...ABOUT, ...pluginAbout(plugin) };
  return (
    <main className="wrap single hub-page">
      <PageHeader title={label} lede={lede} />
      <List label={label}>
        {links.map((l) => <ListRow key={l.href} href={l.href} title={l.label} meta={about[l.href]} />)}
      </List>
    </main>
  );
}
