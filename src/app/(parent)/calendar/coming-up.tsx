import Link from "next/link";
import type { CalendarItem } from "@/lib/calendar/my-calendar";
import { timeWords } from "@/lib/calendar/rules";
import { daysAfter } from "@/lib/volunteer/clock";
import { List, ListRow } from "../../components/ui/list";
import { SectionLabel } from "../../components/ui/section-label";
import { StatusBadge } from "../../components/ui/badge";
import { badgeOf, hrefOf, metaOf } from "./items";

/** A day in words for Home: "Today", "Tomorrow", else "Saturday, December 5" (the club's date, the same for every reader). */
export function dayWords(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === daysAfter(today, 1)) return "Tomorrow";
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * Home's Coming up (the spec's section 4, slice C2): the family's next three items, each a row that opens its own page
 * (a club event, what a due date is for, Volunteer), then the way to the whole Calendar. A server component, given what
 * myCalendar() read for the session's family alone. An item already under way reads "Today".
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
              meta={[`${dayWords(i.startsOn < today ? today : i.startsOn, today)}, ${timeWords(i).replace(/^All day$/, "all day")}`, metaOf(i)]}
              trail={badge ? <StatusBadge tone={badge.tone}>{badge.words}</StatusBadge> : undefined} />
          );
        }) : <ListRow title="Nothing on your calendar for the next eight weeks." />}
      </List>
      <p className="link-line"><Link href="/calendar">See the whole calendar</Link></p>
    </section>
  );
}
