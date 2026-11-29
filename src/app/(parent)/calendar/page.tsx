import { requireParentPage } from "@/lib/guards";
import { myFeedAddress } from "@/lib/calendar/feed";
import { myCalendar, type CalendarItem } from "@/lib/calendar/my-calendar";
import { timeWords } from "@/lib/calendar/rules";
import { sessionFamily } from "@/lib/families/session-family";
import { recordNameWords } from "@/lib/families/words";
import { calendarFeedsAllowed } from "@/lib/settings/calendar";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import { daysAfter, nextDay } from "@/lib/volunteer/clock";
import { PageHeader } from "../../components/ui";
import { NotSetUpBox } from "../family-boxes";
import { AddToCalendar } from "./add-to-calendar";
import { Agenda, type AgendaItem } from "./agenda";

export const metadata = { title: "Calendar" };
export const dynamic = "force-dynamic";

/** How far ahead the Agenda reaches: the next eight weeks. */
const WEEKS = 8;
const DUE_KIND_WORDS: Record<string, string> = { form: "Form", payment: "Payment", volunteer: "Volunteering", checklist: "Checklist" };
const STATE_TONE = { done: "done", waived: "neutral", todo: "due" } as const;

/** One item as the Agenda draws it: its words and where it opens, nothing more (every prop reaches the browser). */
function agendaItem(i: CalendarItem): AgendaItem {
  const at = (day: string, clock: string | null) => (clock ? `${day}T${clock}:00` : day);
  const when = { start: at(i.startsOn, i.startsAt), end: i.allDay ? nextDay(i.endsOn) : at(i.endsOn, i.endsAt), allDay: i.allDay, timeWords: timeWords(i) };
  if (i.type === "club") {
    return { key: `club-${i.id}`, title: i.title, meta: [i.kindWords, i.place, i.forWords].filter(Boolean).join(" · "), href: `/calendar/${i.id}`,
      cancelled: i.cancelled, badge: i.cancelled ? { tone: "neutral", words: "Cancelled" } : null, ...when };
  }
  if (i.type === "signup") return { key: i.key, title: i.title, meta: [i.eventName, i.place].filter(Boolean).join(" · "), href: "/volunteer", cancelled: false, badge: null, ...when };
  return { key: i.key, title: i.title, meta: DUE_KIND_WORDS[i.requirementKind] ?? "", href: i.href, cancelled: false, badge: { tone: STATE_TONE[i.state], words: i.stateWords }, ...when };
}

/**
 * The family's calendar (spec section 4): the Agenda, the next eight weeks by day, with the club's events this family
 * may see, its own volunteer sign-ups and its season's due dates. Each row opens its own page. The family comes from
 * the session and nothing else.
 */
export default async function CalendarPage() {
  const ctx = await requireParentPage("/calendar");
  const [family, today, club] = await Promise.all([sessionFamily(ctx.familyId), clubToday(), getClubSettings()]);
  if (!family) {
    return <main className="wrap single"><PageHeader title="Calendar" /><NotSetUpBox treasurerEmail={club.treasurerEmail} /></main>;
  }
  const until = daysAfter(today, 7 * WEEKS);
  const who = { familyId: ctx.familyId, parentId: ctx.parentId };
  const [items, feeds, address] = await Promise.all([myCalendar(who, today, daysAfter(until, -1)), calendarFeedsAllowed(), myFeedAddress(who)]);
  return (
    <main className="wrap single calendar-page">
      <PageHeader title="Calendar" lede={`Dates for ${recordNameWords(family.name, "family")} and the club's events, for the next eight weeks.`}
        actions={<AddToCalendar address={feeds ? address : null} allowed={feeds} clubName={club.name} />} />
      <Agenda items={items.map(agendaItem)} today={today} until={until} />
    </main>
  );
}
