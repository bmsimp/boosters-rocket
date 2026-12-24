import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { handOutChoices, handOutOffers, handOutStudents, justLent, stillWithout, type HandOutAsked, type HandOutWrong } from "@/lib/lent/hand-out";
import { HAND_OUT_MAX, stillNoneWords } from "@/lib/lent/rules";
import { partInUse } from "@/lib/settings/parts";
import { Button, Card, Checkbox, CalendarDate, EmptyState, FieldError, PageHeader, Select, TextInput } from "@/app/components/ui";
import { lendAction, undoLendAction } from "../actions";
import { HandOutAnswers } from "./answers";
import { HandOutForm } from "./hand-out-form";
import { JustLentList } from "./just-lent";

export const metadata = { title: "Hand out" };
export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;
const HERE = "/staff/lent/out";
const DAY_MS = 86_400_000;
const all = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const one = (v: string | string[] | undefined) => all(v)[0] ?? "";

/** When this visit began, for Just lent: as the address has it, a day ago at the earliest, which it is when it has none. */
function visitSince(raw: string, now: number): Date {
  const asked = /^\d{1,11}$/.test(raw) ? Number(raw) * 1000 : 0;
  return new Date(Math.min(Math.max(asked, now - DAY_MS), now));
}

/** Step 1: which items, for whom, and until when. A plain form whose choices become the address of step 2. */
function WhatToHandOut({ asked, wrong, offers, since }: { asked: HandOutAsked; wrong: HandOutWrong; offers: Awaited<ReturnType<typeof handOutOffers>>; since: string }) {
  const chosen = (id: string) => asked.items.includes(id);
  return (
    <main className="wrap single">
      <PageHeader title="What are you handing out?" back={{ href: "/staff/lent", label: "Back to Lent items" }} />
      <Card>
        {!offers.items.some((i) => i.counts.ready > 0 || chosen(i.id)) ? <EmptyState title="Nothing is ready to lend.">Add pieces to an item on Lent items first.</EmptyState> : (
          <form method="get" action={HERE} className="stack">
            <input type="hidden" name="since" value={since} />
            <fieldset className="checks" aria-describedby={wrong.items ? "items-error" : undefined}>
              <legend>{offers.items.length > HAND_OUT_MAX ? `Items, up to ${HAND_OUT_MAX}` : "Items"}</legend>
              {offers.items.map((i) => <Checkbox key={i.id} id={`item-${i.id}`} name="item" value={i.id} label={`${i.name} (${i.counts.ready} ready to lend)`}
                defaultChecked={chosen(i.id)} disabled={i.counts.ready === 0 && !chosen(i.id)} />)}
              {wrong.items && <FieldError id="items-error">{wrong.items}</FieldError>}
            </fieldset>
            <Select id="group" name="group" label="Who is it for?" defaultValue={offers.groups.some((g) => g.id === asked.group) ? asked.group : ""} error={wrong.group}>
              <option value="">Everyone</option>
              {offers.groups.map((g) => <option key={g.id} value={g.id} disabled={g.students === 0}>{g.name} ({g.students} {g.students === 1 ? "student" : "students"})</option>)}
            </Select>
            <TextInput id="back" name="back" type="date" label="Back by" hint="Families are reminded 14 and 3 days before. Leave it empty if there isn't a date." defaultValue={asked.back} error={wrong.back} />
            <p><Button type="submit" size="lg">Start handing out</Button></p>
          </form>
        )}
      </Card>
    </main>
  );
}

/**
 * Hand out (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2), two steps on a phone. Step 1's choices
 * are in the address and checked here at every load, so a reload or a second phone picks up at step 2: one student at a
 * time, a number box for each item, what this person just lent, and who still has none. `change` goes back to step 1
 * with the choices kept. Not found while lending is off. Not audited: like a group's page, it names students of every
 * family and shows no one family's data.
 */
export default async function HandOutPage({ searchParams }: { searchParams?: Promise<Params> }) {
  const ctx = await requireStaffPage("Lent.Items.ReadWrite");
  if (!(await partInUse("lending"))) notFound();
  const sp = (await searchParams) ?? {}, now = new Date().getTime();
  const asked: HandOutAsked = { items: all(sp.item), group: one(sp.group), back: one(sp.back) };
  const offers = await handOutOffers(), begun = asked.items.length > 0 || sp.since !== undefined;
  const since = begun ? visitSince(one(sp.since), now) : new Date(now), sinceText = String(Math.floor(since.getTime() / 1000));
  const read = begun ? await handOutChoices(asked, offers) : null;
  if (!read?.ok || sp.change !== undefined) return <WhatToHandOut asked={asked} wrong={read && !read.ok ? read.wrong : {}} offers={offers} since={sinceText} />;

  const { items, group, backBy } = read.choices, ids = items.map((i) => i.id);
  const [students, without, lent] = await Promise.all([handOutStudents(group?.id ?? null), stillWithout(ids, group?.id ?? null), justLent(ctx.staffUserId, since)]);
  const change = new URLSearchParams([...ids.map((id) => ["item", id]), ["group", group?.id ?? ""], ["back", backBy ?? ""], ["since", sinceText], ["change", "1"]]);
  return (
    <main className="wrap single">
      <PageHeader title="Hand out" back={{ href: `${HERE}?${change}`, label: "Back to what you're handing out" }}
        lede={group || backBy ? <>{group && `For ${group.name}. `}{backBy && <>Back by <CalendarDate iso={backBy} />.</>}</> : undefined} />
      <HandOutAnswers>
        <Card>
          {students.length === 0 ? <EmptyState title="No active students yet." />
            : <HandOutForm key={[...ids, group?.id, backBy].join()} items={items} students={students} groupId={group?.id ?? null} backBy={backBy} lend={lendAction} />}
        </Card>
        <Card title="Just lent" titleId="just-lent-h">
          <JustLentList rows={lent} undo={undoLendAction} />
          <div className="hand-out-left">{items.map((i) => <p key={i.id}>{stillNoneWords(i.name, without.get(i.id) ?? 0)}</p>)}</div>
        </Card>
      </HandOutAnswers>
    </main>
  );
}
