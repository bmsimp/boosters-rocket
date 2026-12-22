// A line of the Health page (./report.ts) for a worker job that keeps no job_run row of its own: the volunteer
// reminders (src/lib/volunteer/reminders.ts). It says when the job last ran and what it did or that it failed, from what
// the worker marked (src/lib/jobs/marks.ts). The daily check of the buy-out invoices has its line in QuickBooks' plugin
// (src/plugins/quickbooks/buyouts/check-line.ts).
import { failedLast, readMark, REMINDERS_MARK, WAITLIST_MARK } from "@/lib/jobs/marks";
import type { HealthLine } from "./report";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The volunteer reminders: the day before a shift, and the nudges before a volunteer due date. */
export async function volunteerRemindersLine(o: { signin: boolean; welcome: boolean; mailWorking: boolean }): Promise<HealthLine> {
  const mark = await readMark(REMINDERS_MARK);
  const base = { key: "volunteer_reminders" as const, title: "Volunteer reminders",
    times: [{ label: "Last looked", at: mark?.ranAt ?? null }, { label: "Last sent", at: mark?.didAt ?? null }, { label: "Last failure", at: mark?.failedAt ?? null }] };
  const sent = mark?.did?.sent;
  const lastSent = typeof sent === "number" && sent > 0 ? [`The last ones that went: ${plural(sent, "reminder", "reminders")}.`] : [];
  if (!o.signin) {
    return { ...base, state: "off", word: "Off", notes: [], fix: { href: "/staff/settings/parents", label: "Open parent sign-ins" },
      says: "Not sending: parent sign-ins are off. The reminders the day before a shift go while parent sign-ins are on, and the nudges before a volunteer due date while welcome emails are on too." };
  }
  if (!o.mailWorking) {
    return { ...base, state: "off", word: "Waiting for mail", notes: lastSent, fix: { href: "/staff/settings/mail", label: "Open mail settings" },
      says: "Not sending until outgoing mail is set up and tested (the Outgoing mail line)." };
  }
  if (!mark) {
    return { ...base, state: "off", word: "Not yet run", notes: [], fix: null,
      says: "Hasn't run yet. The worker looks every minute, and from 9:00 on the club's clock sends the reminders that are due, a few at a time." };
  }
  const nudgesOff = o.welcome ? [] : ["The nudges before a volunteer due date wait until welcome emails are switched on; the reminders the day before a shift go."];
  if (failedLast(mark)) {
    const f = mark.failure;
    const says = f?.kind === "some_failed"
      ? `${f.count === 1 ? "1 volunteer reminder" : `${f.count} volunteer reminders`} couldn't be sent at the last try. Each is tried again after 15 minutes while it is still the day for it; the Outgoing mail line says whether mail is working.`
      : "The last try to send volunteer reminders stopped with an error. The worker tries again at its next wake, a minute later.";
    return { ...base, state: "attention", word: "Needs attention", says, notes: [...lastSent, ...nudgesOff], fix: f?.kind === "some_failed" ? { href: "/staff/settings/mail", label: "Open mail settings" } : null };
  }
  return { ...base, state: "ok", word: "Working", notes: [...lastSent, ...nudgesOff], fix: null,
    says: "From 9:00 on the club's clock, sends the reminder the day before each shift and the nudges 14 and 3 days before a volunteer due date, a few each minute." };
}

/** The volunteer waitlist: places given to the next in line, and the emails about them. */
export async function volunteerWaitlistLine(o: { volunteering: boolean; signin: boolean; mailWorking: boolean }): Promise<HealthLine> {
  const mark = await readMark(WAITLIST_MARK);
  const base = { key: "volunteer_waitlist" as const, title: "Volunteer waitlist",
    times: [{ label: "Last looked", at: mark?.ranAt ?? null }, { label: "Last gave a place or sent an email", at: mark?.didAt ?? null }, { label: "Last failure", at: mark?.failedAt ?? null }] };
  const paused = "No place is given from a waitlist, and a place that opens is anyone's.";
  if (!o.volunteering) return { ...base, state: "off", word: "Off", notes: [], fix: null, says: `Paused: volunteering isn't open to families. ${paused}` };
  if (!o.signin) return { ...base, state: "off", word: "Off", notes: [], fix: { href: "/staff/settings/parents", label: "Open parent sign-ins" }, says: `Paused: parent sign-ins are off. ${paused}` };
  if (!o.mailWorking) return { ...base, state: "off", word: "Waiting for mail", notes: [], fix: { href: "/staff/settings/mail", label: "Open mail settings" }, says: `Paused until outgoing mail is set up and tested (the Outgoing mail line). ${paused}` };
  if (!mark) return { ...base, state: "off", word: "Not yet run", notes: [], fix: null, says: "Hasn't run yet. The worker looks every minute for places that have opened on full shifts." };
  if (failedLast(mark)) {
    const f = mark.failure;
    return { ...base, state: "attention", word: "Needs attention", notes: [], fix: f?.kind === "some_failed" ? { href: "/staff/settings/mail", label: "Open mail settings" } : null,
      says: f?.kind === "some_failed"
        ? `${plural(f.count, "waitlist email", "waitlist emails")} couldn't be sent at the last try. Each is tried again after 15 minutes, until the shift starts; the Outgoing mail line says whether mail is working.`
        : "The last look at the waitlists stopped with an error. The worker tries again at its next wake, a minute later." };
  }
  return { ...base, state: "ok", word: "Working", notes: [], fix: null,
    says: "Looks every minute: gives a place that opens on a full shift to the next person waiting, or close to the shift emails everyone waiting." };
}
