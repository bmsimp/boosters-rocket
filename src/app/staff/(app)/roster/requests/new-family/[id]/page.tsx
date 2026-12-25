import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { openRegistration, type AddMail, type Match, type RegisteredGuardian, type RegistrationShownToStaff } from "@/lib/registration/staff";
import { booksNouns } from "@/plugins";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, KeyValue, LinkButton, List, ListRow, LocalTime, PageHeader } from "@/app/components/ui";
import { familyPage } from "@/app/staff/(app)/family-pages";
import { BLOCKED_WORDS, listed } from "@/app/staff/(app)/parents/guardian-words";
import { waitWords } from "../answers";
import { addRegistrationAction, closeRegistrationAction, declineRegistrationAction } from "../actions";
import { AddFamily, CloseRequest, type GuardianShown } from "./add-family";

export const metadata = { title: "New family" };
export const dynamic = "force-dynamic";

const matchWords = (m: Match) => (m.same === "family_name" ? { title: `${m.family.name} is in the portal`, meta: "The same family name." }
  : m.same === "student_name" ? { title: `${m.who} is a student of ${m.family.name}`, meta: "The same name." }
  : { title: `${m.who} is a guardian of ${m.family.name}`, meta: "The same email address." });

/** Who will be emailed once the family is added, and what: the welcome, or that the club added their family. */
function mailWords(r: RegistrationShownToStaff): string | null {
  const who = (mail: AddMail) => {
    const names = r.guardians.filter((g) => g.mail === mail).map((g) => g.holder?.name ?? g.name);
    return names.length === 2 ? "Both guardians" : names[0];
  };
  const welcome = who("welcome"), added = who("added");
  // At Strict only the welcome, or a staff member, gets someone their first sign-in.
  const stuck = r.strict && r.guardians.some((g) => g.mail === "added" && (g.holder ? !g.holder.welcomed : !g.added));
  const said = [
    welcome && `${welcome} will get an email to set up their sign-in${r.welcomes === "later" ? " once parent sign-ins are on" : ""}.`,
    added && `${added} will get an email saying the club added their family.`,
    stuck && "Welcome emails are off, so they'll need the club's help to set up their sign-in.",
    ...r.guardians.filter((g) => g.mail === "blocked").map((g) => `${g.holder?.name ?? g.name} is blocked, so they won't be emailed.`),
  ].filter(Boolean);
  return said.length ? said.join(" ") : null;
}

const shown = (g: RegisteredGuardian): GuardianShown => ({ name: g.name, email: g.email, confirmed: g.confirmed, added: g.added,
  holder: g.holder && !g.added ? { id: g.holder.id, name: g.holder.name, says: g.holder.families.length ? `A guardian of ${listed(g.holder.families.map((f) => f.name))}.` : "A guardian of no family now." } : null });

/**
 * A new family's registration (docs/superpowers/specs/2026-12-21-family-registration-design.md, section 4): who may be
 * here already, what the family sent, and the answers. Opened by the registration's own id, and audited before anything
 * is shown (openRegistration()). One whose family is made shows what is done and what is left.
 */
export default async function RegistrationPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Roster.Family.ReadWrite");
  const { id } = await params;
  const r = await openRegistration(id, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: "Roster.Family.ReadWrite", mayLink: can(ctx.effective, "Accounting.Link.ReadWrite") });
  if (!r) notFound();
  const opens = can(ctx.effective, "Roster.Read"); // a family's page is behind it
  const openFamily = (f: Match["family"]) => (opens ? <LinkButton variant="tonal" size="sm" href={familyPage(f.id)}>Open {f.name}</LinkButton> : undefined);
  const waiting = r.state === "waiting", own = r.guardians[0];
  const { books } = await booksNouns();
  const blocked = r.guardians.flatMap((g) => (g.holder?.blocked && !g.added ? [g.holder] : []));
  const close = <CloseRequest act={closeRegistrationAction.bind(null, r.id)} />;
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={!waiting ? r.made?.name ?? r.familyName : r.made ? `Finish adding ${r.made.name}` : `Add ${r.familyName}?`} back={{ href: "/staff/roster/requests", label: "Back to Requests" }}
        lede={<>{own.name} registered on <LocalTime iso={r.sentAt.toISOString()} dateOnly />.</>} />}>
        {!waiting && r.answer ? (
          <Card title="Answered" titleId="answer-h" actions={r.made ? openFamily(r.made) : undefined}>
            <p>{{ added: "Added", declined: "Declined", closed: "Closed", waiting: "" }[r.state]} by {r.answer.by} on <LocalTime iso={r.answer.at.toISOString()} dateOnly />.</p>
            {r.answer.note && <KeyValue items={[{ key: "note", label: "Note, for staff only", value: r.answer.note }]} />}
          </Card>
        ) : (
          <>
            {r.matches.length > 0 && (
              <Card title="May already be here" titleId="matches-h">
                <div className="stack stack-wide">
                  <List className="list-under">{r.matches.map((m, i) => <ListRow key={i} status={{ tone: "due" }} {...matchWords(m)} action={openFamily(m.family)} />)}</List>
                  <p>If it&apos;s the same family, add what&apos;s missing on its page, then close this request. Nobody is emailed.</p>
                  {close}
                </div>
              </Card>
            )}
            <AddFamily made={r.made !== null} familyName={r.familyName} students={r.students} guardians={r.guardians.map(shown)}
              waits={r.made?.waits ? waitWords(r.made.waits, r.made.name, books) : null}
              blocked={blocked.length ? { says: BLOCKED_WORDS, people: can(ctx.effective, "Parents.ReadWrite") ? blocked.map((h) => ({ name: h.name, href: `/staff/parents/${encodeURIComponent(h.id)}` })) : [] } : null} says={mailWords(r)}
              add={addRegistrationAction.bind(null, r.id)} decline={declineRegistrationAction.bind(null, r.id)} declineSays={`${own.name} will get an email saying the club didn't add their family.`} />
            {!r.made && r.matches.length === 0 && (
              <Card title="Already here under another name?" titleId="here-h">
                <div className="stack">
                  <p>Add what&apos;s missing on that family&apos;s page, then close this request. Nobody is emailed.</p>
                  {close}
                </div>
              </Card>
            )}
            {r.made && (
              <Card title="Finishing it by hand" titleId="by-hand-h">
                <div className="stack">
                  <p>If you add what&apos;s missing on the family&apos;s page instead, close this request. Nobody is emailed.</p>
                  {opens && <p>{openFamily(r.made)}</p>}
                  {close}
                </div>
              </Card>
            )}
          </>
        )}
      </PageAnswer>
    </main>
  );
}
