import type { CalendarItem } from "@/lib/calendar/my-calendar";
import { timeWords } from "@/lib/calendar/rules";
import { clockWords, daysAfter } from "@/lib/volunteer/clock";
import { List, ListRow } from "../../components/ui/list";
import { SectionLabel } from "../../components/ui/section-label";
import { StatusBadge } from "../../components/ui/badge";
import { badgeOf, hrefOf, metaOf } from "./items";
import { LinkButton } from "@/app/components/ui";

/** A day in words for Home: "Today", "Tomorrow", else "Saturday, December 5" (the club's date, the same for every reader). */
export function dayWords(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === daysAfter(today, 1)) return "Tomorrow";
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * When an item is, for Home: "Today, 7:00 pm to 9:30 pm", "Tuesday, December 1, all day", or, for one already under way
 * since an earlier day, until when ("Under way, until today at 9:00 pm", "Under way, until Sunday, November 29").
 */
export function whenOnHome(i: CalendarItem, today: string): string {
  if (i.startsOn < today) {
    const until = dayWords(i.endsOn, today).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase());
    return `Under way, until ${until}${i.allDay || !i.endsAt ? "" : ` at ${clockWords(i.endsAt)}`}`;
  }
  return `${dayWords(i.startsOn, today)}, ${timeWords(i).replace(/^All day$/, "all day")}`;
}

/**
 * Home's Coming up (the spec's section 4, slice C2): the family's next three items, each a row that opens its own page
 * (a club event, what a due date is for, Volunteer), then the way to the whole Calendar. A server component, given what
 * myCalendar() read for the session's family alone.
 */
export function HomeComingUp({ items, today }: { items: CalendarItem[]; today: string }) {
  return (
    <section className="home-coming-up" aria-labelledby="coming-h">
      <SectionLabel id="coming-h">Coming up</SectionLabel>
      <List>
        {items.length > 0 ? items.map((i) => {
          const badge = badgeOf(i);
          return (
            <ListRow key={i.type === "club" ? i.id : i.key} href={hrefOf(i)}
              className={i.type === "club" && i.cancelled ? "calendar-cancelled" : undefined}
              title={i.title}
              meta={[whenOnHome(i, today), metaOf(i)]}
              trail={badge ? <StatusBadge tone={badge.tone}>{badge.words}</StatusBadge> : undefined} />
          );
        }) : <ListRow title="Nothing coming up in the next eight weeks." />}
      </List>
      <p><LinkButton variant="outlined" href="/calendar">See the whole calendar</LinkButton></p>
    </section>
  );
}
