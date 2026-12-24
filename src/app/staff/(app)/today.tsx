import type { HomeLine } from "@/plugins/types";
import { waitingRequests } from "@/lib/parents/guardian-request-answers";
import { registrationIsFull } from "@/lib/registration/link-settings";
import { waitingRegistrations } from "@/lib/registration/staff";
import { formsToChase, shiftsToFill, SOON_DAYS } from "@/lib/staff-home/today";
import { absencesToday } from "@/lib/calendar/attendance";
import { didntPost } from "@/lib/messages/scheduled";
import { Card, List, ListRow, LinkButton, StateWords, type Tone } from "@/app/components/ui";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** `tone`: the ring before the row; due (a clock) unless it needs a person now (late, an alert: a change stuck, which nothing retries). */
type Item = { key: string; words: string; detail: string | string[]; href: string; link: string; tone?: Tone };

/**
 * What needs doing today on the staff home: one line for each thing waiting, as a count in words
 * with the way to it: a row of a List each, its due ring, its count as the title, what it means under it, and its link
 * as the row's compact action. Each kind is read only for staff who hold its permission, and only counts are read, but
 * for the titles of scheduled messages that didn't post, those this person may see. With nothing
 * waiting the box says so in one calm line. `plugin`: the lines the plugins that are on add (the `staff.homeLines` slot,
 * stage 5's slice P3: QuickBooks' changes on their way), first, as they were before the slot.
 * `messages`: null for staff who don't see club messages, else whether they see those to one family.
 */
export async function TodayBox({ plugin, requests, forms, shifts, events, messages }: { plugin: HomeLine[]; requests: boolean; forms: boolean; shifts: boolean; events: boolean; messages: { oneFamily: boolean } | null }) {
  const [guardians, families, full, chase, fill, out, unposted] = await Promise.all([
    requests ? waitingRequests() : 0,
    requests ? waitingRegistrations() : 0,
    requests ? registrationIsFull() : false,
    forms ? formsToChase() : null,
    shifts ? shiftsToFill() : null,
    events ? absencesToday() : [],
    messages ? didntPost(messages.oneFamily) : [],
  ]);
  const items: Item[] = plugin.map(({ late, ...l }) => ({ ...l, ...(late ? { tone: "late" as const } : {}) }));
  if (full) items.push({ key: "registration", words: "Registration is full", detail: "New families can't register until some waiting ones are answered, or a day has passed.",
    href: "/staff/roster/requests", link: "Open Requests", tone: "late" });
  if (unposted.length > 0) items.push({ key: "scheduled", words: `${count(unposted.length, "scheduled message", "scheduled messages")} didn't post`, detail: unposted, href: "/staff/messages", link: "Open Messages", tone: "late" });
  const asked = guardians + families;
  if (asked > 0) items.push({ key: "requests", words: asked === 1 ? "1 request from a family is waiting" : `${asked} requests from families are waiting`,
    detail: families === 0 ? "A parent asked the club to add another guardian." : guardians === 0 ? "A new family registered." : "New families registered, and parents asked to add a guardian.", href: "/staff/roster/requests", link: "Open Requests" });
  if (chase && chase.dueSoon.forms > 0) items.push({ key: "due", words: `${count(chase.dueSoon.unsigned, "form", "forms")} still to sign, due within ${SOON_DAYS} days or already due`,
    detail: `${chase.dueSoon.forms === 1 ? "One of this season's forms" : `${chase.dueSoon.forms} of this season's forms`}. "Remind now" emails the guardians who haven't signed.`, href: "/staff/forms", link: "Open Signed forms" });
  if (chase && chase.sealingLate > 0) items.push({ key: "sealing", words: `${count(chase.sealingLate, "form", "forms")} signed but not yet finished by ${chase.service}`,
    detail: `Everyone signed over an hour ago, but ${chase.service} hasn't sealed it yet. The Health page says what to check.`, href: "/staff/forms", link: "Open Signed forms" });
  if (chase && chase.evidenceLate > 0) items.push({ key: "evidence", words: `${count(chase.evidenceLate, "signed form", "signed forms")} waiting for the signed copy to be kept`,
    detail: `Sealed over an hour ago. The worker fetches signed copies from ${chase.service} a few at a time.`, href: "/staff/forms", link: "Open Signed forms" });
  if (fill && fill.shifts > 0) items.push({ key: "shifts", words: `${count(fill.places, "place", "places")} to fill on ${count(fill.shifts, "shift", "shifts")} in the next ${SOON_DAYS} days`,
    detail: "Families see how many places are left; nobody is told who signed up.", href: "/staff/volunteer", link: "Open Volunteering" });

  // Today's events that ask, with who can't make them as a count (docs/superpowers/specs/2026-12-22-cant-make-it-design.md).
  for (const e of out) items.push({ key: `absent-${e.id}`, words: `${e.title} today: ${e.out} can't make it`, detail: "See who on the event's page.", href: `/staff/calendar/${e.id}`, link: "Open the event", tone: "info" });

  return (
    <Card title="Today" titleId="today-h">
      {items.length === 0 ? <StateWords state="done" words="Nothing needs doing today." /> : (
        <List className="list-under">{items.map((i) => (
          <ListRow key={i.key} data-today={i.key} status={{ tone: i.tone ?? "due" }} title={i.words} meta={i.detail}
            action={<LinkButton variant="tonal" size="sm" href={i.href}>{i.link}</LinkButton>} />))}</List>
      )}
    </Card>
  );
}
