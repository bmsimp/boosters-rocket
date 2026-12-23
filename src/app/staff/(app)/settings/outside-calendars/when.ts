import { clockWords } from "@/lib/volunteer/clock";

/** "Wed, Feb 3, 2027": an outside event's day on the club's clock, the same for every reader. */
export function dayWords(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** "All day", "7:00 pm", "7:00 pm to 9:00 pm", and with its last day for one over several. An outside event may have no end. */
export function eventTimeWords(e: { startsOn: string; endsOn: string; allDay: boolean; startsAt: string | null; endsAt: string | null }): string {
  const later = e.endsOn === e.startsOn ? "" : dayWords(e.endsOn);
  if (e.allDay) return later ? `All day, to ${later}` : "All day";
  const from = clockWords(e.startsAt!);
  return e.endsAt === null ? from : `${from} to ${later ? `${later}, ` : ""}${clockWords(e.endsAt)}`;
}
