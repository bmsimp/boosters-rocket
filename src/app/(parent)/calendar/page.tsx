import { requireParentPage } from "@/lib/guards";
import { myFeedAddress } from "@/lib/calendar/feed";
import { myCalendar } from "@/lib/calendar/my-calendar";
import { CANT_SHOW, outsideEvents } from "@/lib/calendar/outside";
import { sessionFamily } from "@/lib/families/session-family";
import { calendarFeedsAllowed } from "@/lib/settings/calendar";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { Notice, PageHeader, ShowChoice, type ShowOption } from "../../components/ui";
import { NotSetUpBox } from "../family-boxes";
import { AddToCalendar } from "./add-to-calendar";
import { agendaItem, monthItem, monthStart, outsideAgendaItem, outsideMonthItem } from "./items";
import { Agenda, Month } from "./views";

export const metadata = { title: "Calendar" };
export const dynamic = "force-dynamic";

/** How far ahead the Agenda reaches: the next eight weeks. */
const WEEKS = 8;
/** The months the Month moves between: last month, this one and the eleven after it. */
const MONTHS_BACK = 1;
const MONTHS_AHEAD = 12;

type View = "agenda" | "month";
/** Agenda and Month, each at its own address, so Back and a shared address both work. */
const VIEWS: ShowOption[] = [
  { key: "agenda", label: "Agenda", href: "/calendar" },
  { key: "month", label: "Month", href: "/calendar?view=month" },
];

/** Above the calendar when an outside calendar couldn't be read. */
const CantShow = <Notice tone="info" live="none">{CANT_SHOW}</Notice>;

/**
 * The family's calendar (spec section 4): the Agenda (the default; the next eight weeks by day) or the Month, switched
 * by links, with the club's events this family may see, its own volunteer sign-ups and its season's due dates, and the
 * events of the outside calendars staff show, the same for every family. Those are read apart from the family's own
 * (outsideEvents()), so when they can't be read the family's dates are still drawn, with a line saying so. Each item
 * opens its own page. The family comes from the session and nothing else; the address only says which view.
 */
export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const ctx = await requireParentPage("/calendar");
  const view: View = (await searchParams).view === "month" ? "month" : "agenda";
  const [family, today, club] = await Promise.all([sessionFamily(ctx.familyId), clubToday(), getClubSettings()]);
  if (!family) {
    return <main className="wrap single"><PageHeader title="Calendar" /><NotSetUpBox treasurerEmail={club.treasurerEmail} /></main>;
  }
  const who = { familyId: ctx.familyId, parentId: ctx.parentId };
  // Add to my calendar, the page's main button in either view: the guardian's own link, while the club allows links.
  const [feeds, address] = await Promise.all([calendarFeedsAllowed(), myFeedAddress(who)]);
  const add = (others: boolean) => <AddToCalendar address={feeds ? address : null} allowed={feeds} clubName={club.name} others={others} />;
  if (view === "month") {
    const from = monthStart(today, -MONTHS_BACK), until = monthStart(today, MONTHS_AHEAD);
    const [items, others] = await Promise.all([myCalendar(who, from, daysAfter(until, -1)), outsideEvents(ctx.familyId, from, daysAfter(until, -1))]);
    return (
      <main className="wrap single calendar-page">
        <PageHeader title="Calendar" actions={add(others.events.length > 0)} />
        <ShowChoice label="Calendar view" options={VIEWS} current="month" />
        {others.failed && CantShow}
        <Month items={[...items.map(monthItem), ...others.events.map(outsideMonthItem)]} today={today} from={from} until={until} />
      </main>
    );
  }
  const until = daysAfter(today, 7 * WEEKS);
  const [items, others] = await Promise.all([myCalendar(who, today, daysAfter(until, -1)), outsideEvents(ctx.familyId, today, daysAfter(until, -1))]);
  return (
    <main className="wrap single calendar-page">
      <PageHeader title="Calendar" lede="The next eight weeks." actions={add(others.events.length > 0)} />
      <ShowChoice label="Calendar view" options={VIEWS} current="agenda" />
      {others.failed && CantShow}
      <Agenda items={[...items.map(agendaItem), ...others.events.map(outsideAgendaItem)]} today={today} until={until} />
    </main>
  );
}
