import type { StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { loadRosterPage, rosterFamilies } from "@/plugins/quickbooks/books/queries";
import { connectedToAnotherCompany, linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { rosterCounts } from "@/app/staff/(app)/settings/quickbooks/roster-counts";
import { Button, Card, DataTable, EmptyState, LinkButton, Notice, PageHeader, StatusBadge, TextInput, Toolbar, type Column, type Tone } from "@/app/components/ui";
import { DisconnectedNotice, Freshness } from "@/plugins/quickbooks/families/freshness";
import { CreateBox } from "@/plugins/quickbooks/families/changes";
import { DownloadListButton } from "@/app/staff/(app)/download-list-button";
import { familyPage } from "@/app/staff/(app)/family-pages";
import { countShown, inView, type Standing } from "@/app/staff/(app)/standing";
import { MatchesElsewhere, StandingChoice } from "@/app/staff/(app)/standing-choice";
import type { AppFamilyId } from "@/lib/families/ids";
import { familiesBeingMade } from "@/plugins/quickbooks/writes/writes";
import { endedLinksHeld } from "@/plugins/quickbooks/links/ended-links";


const HERE = "/staff/roster";

/**
 * `status`: the customer's own standing in QuickBooks; null for a family the roster lists no customer for. `linked`:
 * the family has a link at all; `making`: it has none yet, and its own create is waiting on the queue (stage 3's slice 9d);
 * `active`: its own record is active in the portal;
 * `held`: it has none since it was unlinked, and its customer is still in the books (stage 4's slice M3b2,
 * endedLinksHeld()). The row names the family only, never that customer.
 */
type Row = { id: AppFamilyId; name: string; students: number | null; parents: number | null; status: boolean | null; linked: boolean; active: boolean; making: boolean; held: boolean };
/** Whether a family is linked to QuickBooks, in words, and its customer's standing there when it is. */
const linkWords = (r: Row) => (r.status !== null ? (r.status ? "Linked: active" : "Linked: inactive") : r.linked ? "Linked: not listed as a family now"
  : !r.active ? "Not linked: inactive in the portal" : r.making ? "Not linked yet: being made in QuickBooks" : r.held ? "Not linked: its customer is still in the books" : "Not linked: in the portal only");
/** The tone of those words' badge: linked and active, something to look at (a link QuickBooks doesn't list as a family, a customer still in the books), or neither. */
const linkTone = (r: Row): Tone => (r.status !== null ? (r.status ? "done" : "neutral") : r.linked || (r.active && r.held) ? "due" : "neutral");

/**
 * The Families list while QuickBooks is on (the slot `staff.familyPages`, slice P7 moved it here from its page,
 * src/app/staff/(app)/roster/page.tsx, which guards it): the portal's families with what QuickBooks holds for each.
 */
export async function quickbooksFamiliesPage({ ctx, typed, show }: { ctx: StaffCtx; typed: string; show: Standing }) {
  const q = typed.toLowerCase();
  // The tag first: the roster the page then shows is that company's or a later one, never an earlier one.
  const rosterTag = await currentRosterTag();
  const page = await loadRosterPage();
  // Adding a family is the portal's own (stage 3's slice 9d): offered wherever the list is, connected or not, and made
  // in QuickBooks too only by staff who may link families to accounting while QuickBooks is connected.
  // Not while QuickBooks is connected to another company than the roster's: addFamily() refuses then (WRITE_COPY.noRoster).
  const mayAdd = can(ctx.effective, "Roster.Family.ReadWrite") && !(await connectedToAnotherCompany());
  const goes = !can(ctx.effective, "Accounting.Link.ReadWrite") ? "no_permission" as const : page.connected ? "sends" as const : "not_connected" as const;
  const admin = can(ctx.effective, "Settings.QuickBooks.ReadWrite");
  const settings = admin ? <> <LinkButton plain variant="tonal" size="sm" href="/staff/settings/quickbooks">Open QuickBooks settings</LinkButton></> : " An Admin can do that under QuickBooks.";
  const matches = (name: string) => !q || name.toLowerCase().includes(q); // a plain substring: nothing typed is a pattern
  const roster = page.lastOkAt ? page.roster : null; // a shape with no successful read has nothing real to list
  const unread = Boolean(page.roster && !page.lastOkAt);
  // The families are the app's own records (stage 3 of the app-owned families spec), each with what QuickBooks holds
  // for its customer, from the roster read above: every one has a page, addressed by its record.
  const families = roster ? await rosterFamilies(page) ?? [] : [];
  const making = families.some((f) => !f.linked) ? await familiesBeingMade() : new Set<string>();
  // Those with no link unlinked from a customer the books still hold (slice M3b2): one read for them all, none when there are none.
  const held = (await endedLinksHeld({ families: families.filter((f) => !f.linked).map((f) => f.id) })).families;
  // The portal's own record says active or inactive: a family active here and inactive in the books stays under Active.
  const { rows, others } = inView(families.filter((f) => matches(f.name)), show);
  const listed: Row[] = rows.map((f) => ({ id: f.id, name: f.name,
    students: roster?.kind === "flat" ? null : f.students.filter((s) => s.active || s.customer).length, parents: roster?.kind === "flat" ? null : f.parents.length, status: f.customer?.active ?? null,
    linked: f.linked, active: f.active, making: making.has(String(f.id)), held: held.has(f.id) }));
  // Needs attention names QuickBooks' customers: each family's (or member's) is linked to its page through the family
  // kind of link, for the whole list in one lookup; a customer with none has no page, and its name links nowhere.
  const withPage = !roster ? [] : roster.kind === "flat" ? roster.members.map((m) => m.qboId) : roster.families.map((f) => f.customer.qboId);
  const pageOf = (await linksOfCustomers({ families: withPage, students: [] })).familyOfCustomer;
  const named = (qboId: string | null, name: string) => { const at = qboId === null ? undefined : pageOf.get(qboId); return at ? <a href={familyPage(at)}>{name}</a> : name; };
  // The rows are records, which no read of QuickBooks makes (stage 3's slice 9c): a customer added in QuickBooks, or a
  // cache read before the portal recorded its company (shown while QuickBooks is disconnected), lists customers the
  // records don't hold.
  const listedInCache = !roster ? 0 : roster.kind === "flat" ? roster.members.length : roster.families.length;
  const noun = roster?.kind === "flat" ? "member" : "family";
  const nouns = roster?.kind === "flat" ? "members" : "families", both = { one: noun, many: nouns };
  const columns: Column<Row>[] = [
    { key: "name", header: roster?.kind === "flat" ? "Member" : "Family", rowHeader: true, sorted: "ascending", cell: (r) => <a href={familyPage(r.id)}>{r.name}</a> },
    ...(roster?.kind === "flat" ? [] : [
      { key: "students", header: "Students", numeric: true, cell: (r: Row) => r.students },
      { key: "parents", header: "Parents", numeric: true, cell: (r: Row) => r.parents },
    ]),
    { key: "status", header: "In QuickBooks", cell: (r) => <StatusBadge tone={linkTone(r)}>{linkWords(r)}</StatusBadge> },
  ];
  return (
    <main className="wrap single">
      <PageHeader title="Roster" lede={<>A change made in QuickBooks doesn&apos;t change them.</>}
        actions={rows.some((r) => r.active) ? <DownloadListButton href="/staff/roster/download" find={typed} /> : undefined} />

      {!roster && (
        <Notice tone={page.brokenTypes.length ? "warning" : "info"} title="Nothing to show yet" titleId="roster-none-h">
          <p>{page.brokenTypes.length ? <>The membership shape names a customer type QuickBooks no longer has, so the roster can&apos;t be shown until the shape is chosen again.{settings}</>
            : unread ? <>The roster hasn&apos;t been read from QuickBooks yet.</>
            : page.connected ? <>The membership shape hasn&apos;t been chosen yet.{settings}</>
            : <>QuickBooks isn&apos;t connected yet.{settings}</>}</p>
        </Notice>
      )}

      {roster && <DisconnectedNotice page={page} admin={admin} />}
      {roster && (
        <Card title={roster.kind === "flat" ? "Members" : "Families"} titleId="roster-list-h" description={<>In QuickBooks: {rosterCounts(roster)}</>}>
          <StandingChoice here={HERE} show={show} typed={typed} />
          <form method="get" role="search">
            {show !== "active" && <input type="hidden" name="show" value={show} />}
            <Toolbar label="Search the roster">
              <TextInput id="roster-q" label={`Find a ${noun}`} name="q" type="search" defaultValue={typed} autoComplete="off" />
              <Button type="submit" variant="outlined">Find</Button>
            </Toolbar>
          </form>
          {rows.length > 0 ? <DataTable caption={typed ? <>{countShown(rows.length, show, both)} matching &quot;{typed}&quot;</> : `${countShown(rows.length, show, both)}, by name`}
                columns={columns} rows={listed} rowKey={(r) => String(r.id)} />
            : !typed && families.length > 0 ? <EmptyState title={`No ${show} ${nouns}.`} />
            : others === 0 && <Notice tone="info">{typed ? <>No {noun} matches &quot;{typed}&quot;.</>
                : listedInCache > 0 ? <>QuickBooks lists {nouns}, but none is one of the portal&apos;s own. Reading QuickBooks doesn&apos;t bring customers into the portal.</>
                : roster.kind === "flat" ? "QuickBooks lists no customers of the member types." : "QuickBooks lists no customers of the family type."}</Notice>}
          <MatchesElsewhere here={HERE} show={show} typed={typed} others={others} noun={both} />
        </Card>
      )}

      {roster && page.attention.length > 0 && (
        <Card title={<>Needs attention ({page.attention.length})</>} titleId="roster-attn-h"
          description={<>Fix each in QuickBooks, or on the family&apos;s page.</>}>
          <DataTable caption="What to tidy, for each customer" captionHidden rowKey={(a) => a.key} rows={page.attention.map((a, i) => ({ ...a, key: `${a.rule}-${a.qboId ?? a.name}-${i}` }))}
            columns={[
              { key: "name", header: "Customer", rowHeader: true, cell: (a) => named(a.qboId, a.name) },
              { key: "detail", header: "What to tidy", cell: (a) => a.detail },
            ]} />
        </Card>
      )}

      {/* Not while the cache names no company (read before the portal recorded it): addFamily() refuses there. */}
      {roster && page.shape && mayAdd && rosterTag !== "none" && <CreateBox shape={page.shape} rosterTag={rosterTag} goes={goes}
        memberTypes={page.shape.kind === "flat" ? page.shape.memberTypeIds.map((t) => ({ qboId: t, name: page.types.find((x) => x.qboId === t)?.name ?? "A member type" })) : []} />}

      <Freshness page={page} admin={admin} />
    </main>
  );
}
