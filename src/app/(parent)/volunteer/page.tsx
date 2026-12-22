import { requireParentPage } from "@/lib/guards";
import { accountingOn } from "@/plugins";
import { formatMoney } from "@/lib/cents";
import { loadMyFamily } from "@/lib/parents/my-family";
import { loadMySeason, type MySeason } from "@/lib/seasons/my-season";
import type { Line } from "@/lib/seasons/progress";
import { getClubSettings } from "@/lib/settings/club";
import { partInUse } from "@/lib/settings/parts";
import { loadMyCredit } from "@/lib/volunteer/credit";
import { loadMyVolunteering } from "@/lib/volunteer/my-volunteer";
import { loadMyWaits } from "@/lib/volunteer/my-waitlist";
import { placesWords } from "@/lib/volunteer/rules";
import { NotSetUpBox } from "../family-boxes";
import { RequirementDue, RequirementTitle } from "../season-parts";
import { Card, EmptyState, LinkButton, List, ListRow, ListSubRow, PageHeader, StateWords } from "../../components/ui";
import { cancelSignupAction, leaveWaitlistAction } from "./actions";
import { CancelSignup, LeaveWaitlist } from "./volunteer-forms";
import { Announcer } from "../announce";
import { ComingSoon } from "../coming-soon";

export const metadata = { title: "Volunteer" };

/** The volunteering the current season asks of the family and of each student, with where each stands. */
function volunteerLines(season: MySeason | null): { key: string; who: string; lines: Line[] }[] {
  if (!season) return [];
  const family = season.steps.flatMap((s) => s.family).filter((l) => l.kind === "volunteer");
  const students = new Map<string, { key: string; who: string; lines: Line[] }>();
  for (const step of season.steps) for (const s of step.students) {
    const lines = s.lines.filter((l) => l.kind === "volunteer");
    // By the student's own record, never by name: two students may share one.
    if (lines.length) students.set(String(s.id), { key: String(s.id), who: s.name, lines: [...(students.get(String(s.id))?.lines ?? []), ...lines] });
  }
  return [...(family.length ? [{ key: "family", who: "Your family", lines: family }] : []), ...students.values()];
}

/**
 * Volunteer: what the club asks, the family's own sign-ups and places on a waitlist with a way to cancel, and the upcoming events with their
 * shifts. Of other families a parent sees only how many places each shift has filled. Everything is read for the
 * session's family alone (src/lib/volunteer/my-volunteer.ts). While the club has volunteering set to coming soon
 * (src/lib/settings/parts.ts), the page says only that.
 */
export default async function VolunteerPage() {
  const ctx = await requireParentPage("/volunteer");
  // While the club has volunteering set to coming soon, the page says so and nothing else: nothing of the family is read.
  if (!(await partInUse("volunteering"))) return <main className="wrap single volunteer-page"><PageHeader title="Volunteer" /><ComingSoon part="volunteering" /></main>;
  const [family, club] = await Promise.all([loadMyFamily(ctx), getClubSettings()]);
  if (!family) {
    return <main className="wrap single"><PageHeader title="Volunteer" /><NotSetUpBox treasurerEmail={club.treasurerEmail} /></main>;
  }
  // Paying instead: an accounting plugin's offer (`volunteer.requirementOffers`), on what isn't met yet, and wherever a
  // buy-out stands; none while no accounting system is on. Handed the session's family alone.
  const offers = (await accountingOn())?.slots["volunteer.requirementOffers"];
  const [mine, waits, season, credit, payInstead] = await Promise.all([loadMyVolunteering(ctx), loadMyWaits(ctx), loadMySeason(ctx), loadMyCredit(ctx), offers?.mine(ctx) ?? []]);
  const asked = volunteerLines(season);
  return (
    <main className="wrap single volunteer-page">
      <PageHeader title="Volunteer" lede={<>Shifts the club needs help with, for {family.name}. Pick one with a free place, then say who will do it.</>} />

      {asked.length > 0 && (
        // The family and each student a row, each requirement indented under it with where it stands, as on Home.
        <Card title="What the club asks" titleId="asked-h">
          <List>
            {asked.map((a) => (
              <ListRow key={a.key} title={a.who} sub={a.lines.map((line) => (
                <ListSubRow key={line.requirementId} title={<RequirementTitle line={line} />}
                  meta={<><StateWords state={line.state} words={line.words} /><RequirementDue line={line} today={season!.today} /></>} />
              ))} />
            ))}
          </List>
        </Card>
      )}

      {payInstead.length > 0 && (
        <Card title="Pay instead of volunteering" titleId="pay-h"
          description={<>If you can&apos;t make the shifts, you can pay for what&apos;s left instead. The club sends an invoice to your Payments page.</>}>
          <List>
            {payInstead.map((b) => (
              <ListRow key={`${b.requirementId}-${b.key}`} title={b.title} meta={[b.who, b.standing]}
                detail={b.amountCents !== null
                  ? <LinkButton size="sm" variant="tonal" className="pay" href={`/volunteer/pay-instead/${b.requirementId}/${b.key}`}>Pay instead of volunteering ({formatMoney(b.amountCents)})<span className="visually-hidden">: {b.title}, {b.who}</span></LinkButton>
                  : <LinkButton size="sm" variant="tonal" className="pay" href={`/volunteer/pay-instead/${b.requirementId}/${b.key}`}>See your buy-out<span className="visually-hidden">: {b.title}, {b.who}</span></LinkButton>} />
            ))}
          </List>
        </Card>
      )}

      <Card title="Your sign-ups" titleId="mine-h">
        <Announcer>
        {mine.signups.length + waits.length === 0 ? <p>Nobody in your family is signed up for a shift yet.</p> : (
          <List>
            {mine.signups.map((s) => (
              // A place is neutral while it stands ("Signed up") and done once checked in; one the club cancelled has no
              // state of its own, only the sentence under it.
              <ListRow key={s.id} title={<>{s.eventName}{s.role ? `, ${s.role}` : ""}</>}
                status={s.checkedIn ? { tone: "done", words: "Checked in" } : s.cancel === "cancelled" ? undefined : { tone: "neutral", words: "Signed up" }}
                meta={[<>{s.dateWords}, {s.timeWords} · {s.location}</>, s.who === "You" ? "You're doing this one" : `${s.who} is doing this one`]}
                detail={<>
                  {s.cancel === "cancelled" && <p className="help">The club cancelled this shift. There&apos;s nothing you need to do.</p>}
                  {s.cancel === "open" && (
                    <>
                      <span className="hint">You can cancel here until {s.cancelUntil}.</span>
                      <CancelSignup label={s.who === "You" ? "Cancel my sign-up" : `Cancel ${s.who}'s sign-up`} act={cancelSignupAction.bind(null, s.id)} />
                    </>
                  )}
                  {s.cancel === "closed" && s.corrected && <p className="help">The club has updated this check-in. If something isn&apos;t right, please talk to {s.contact}.</p>}
                  {s.cancel === "closed" && !s.checkedIn && !s.corrected && s.started && <p className="help">This shift has started. To check in, scan the club&apos;s check-in code at the shift. If you can&apos;t make it, please contact {s.contact}.</p>}
                  {s.cancel === "closed" && !s.checkedIn && !s.corrected && !s.started && <p className="help">It&apos;s less than {mine.cutoffHours} {mine.cutoffHours === 1 ? "hour" : "hours"} before the shift, so it can&apos;t be cancelled here. If you can&apos;t make it, please contact {s.contact}.</p>}
                </>} />
            ))}
            {waits.map((w) => (
              <ListRow key={w.id} title={<>{w.eventName}{w.role ? `, ${w.role}` : ""}</>} status={{ tone: "neutral", words: "On the waitlist" }}
                meta={<>{w.dateWords}, {w.timeWords} · {w.location}</>}
                detail={<><p className="help">{w.words}</p>
                  <LeaveWaitlist label={w.who === "You" ? "Leave the waitlist" : `Take ${w.who} off the waitlist`} about={`${w.eventName}, ${w.timeWords}`} act={leaveWaitlistAction.bind(null, w.id)} /></>} />
            ))}
          </List>
        )}
        </Announcer>
      </Card>

      {credit.length > 0 && (
        <Card title="Done so far" titleId="done-h" description={<>Thank you! Here&apos;s what your family has done so far, newest first.</>}>
          <List>
            {credit.map((c) => c.kind === "checkin"
              ? <ListRow key={c.id} status={{ tone: "done", words: c.words }} title={c.event} meta={[c.when, c.who === "You" ? "you" : c.who]} />
              : <ListRow key={c.id} status={{ tone: "done", words: c.words }} title={<>{c.amount} toward {c.toward}</>} meta={c.who} />)}
          </List>
        </Card>
      )}

      {mine.events.length === 0 ? (
        <Card title="Upcoming events" titleId="events-h"><EmptyState title="There are no volunteer shifts coming up right now.">Check back soon.</EmptyState></Card>
      ) : mine.events.map((e) => (
        <Card key={e.id} title={e.name} titleId={`event-${e.id}`} description={<>{e.dateWords} · {e.location}</>}>
          {e.description && <p className="volunteer-about">{e.description}</p>}
          <p className="help">Questions? Contact {e.contact}.</p>
          <List>
            {e.shifts.map((s) => (
              <ListRow key={s.id} title={<>{s.timeWords}{s.role ? `, ${s.role}` : ""}</>}
                status={s.state === "open" ? undefined : { tone: "neutral", words: s.state === "full" ? "Full" : "Started" }}
                meta={<span className="num">{placesWords(s)}</span>}
                action={s.state === "open" && <LinkButton size="sm" variant="tonal" className="pay" href={`/volunteer/shifts/${s.id}`}>Sign up<span className="visually-hidden"> for {s.timeWords}{s.role ? `, ${s.role}` : ""}</span></LinkButton>}
                detail={s.state === "full" && <LinkButton size="sm" variant="tonal" className="pay" href={`/volunteer/shifts/${s.id}`}>Join the waitlist<span className="visually-hidden"> for {s.timeWords}{s.role ? `, ${s.role}` : ""}</span></LinkButton>} />
            ))}
          </List>
        </Card>
      ))}
    </main>
  );
}
