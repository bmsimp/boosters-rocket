import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { openRequest, type Holder, type RequestShown } from "@/lib/parents/guardian-request-answers";
import { can } from "@/lib/permissions/effective";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, EmptyState, KeyValue, List, ListRow, LocalTime, Notice, PageHeader } from "@/app/components/ui";
import { familyPage } from "@/app/staff/(app)/family-pages";
import { ADD_REFUSED, listed } from "@/app/staff/(app)/parents/guardian-words";
import { addRequestedGuardianAction, declineRequestAction } from "../actions";
import { AnswerRequest } from "./answer";

export const metadata = { title: "Request" };
export const dynamic = "force-dynamic";

/** What the portal knows of the address asked for, in one sentence. */
function holderWords(h: Holder | null): string {
  if (!h) return "Nobody in the portal has this address.";
  if (h.blocked) return `In the portal as ${h.name}, who is blocked.`;
  if (h.here) return `In the portal as ${h.name}, already a guardian of this family.`;
  if (h.before) return `In the portal as ${h.name}, a guardian of this family before.`;
  return h.families.length ? `In the portal as ${h.name}, a guardian of ${listed(h.families.map((f) => f.name))}.` : `In the portal as ${h.name}, a guardian of no family now.`;
}

/** What adding them does, and the button that does it; `add` null when only a decline is left, with why. */
function adding(r: RequestShown): { says: ReactNode; add: { label: string; samePerson: string | null; before: boolean } | null } {
  const h = r.holder;
  if (!r.asker.guardian) return { says: <Notice tone="warning" live="none">{r.asker.name} is blocked or no longer a guardian of this family, so this request can only be declined.</Notice>, add: null };
  if (h?.blocked) return { says: <Notice tone="warning" live="none">{ADD_REFUSED.blocked}</Notice>, add: null };
  if (!r.family.active && !h?.here) return { says: <Notice tone="warning" live="none">{ADD_REFUSED.inactive}</Notice>, add: null };
  if (h?.here) return { says: <p>{h.name} can see this family already. Marking the request as added changes nothing for them.</p>, add: { label: "Mark as added", samePerson: h.id, before: false } };
  const emailed = r.welcomes && !h?.welcomed ? ", and will get an email to set up their sign-in." : ".";
  if (h?.before) {
    return { says: <Notice tone="warning" live="none">{h.name} was a guardian of this family before, and the club ended that. Adding them gives their sign-in for {r.family.name} back.{emailed !== "." && " They'll get an email to set it up."}</Notice>,
      add: { label: `Add ${h.name} back to this family`, samePerson: h.id, before: true } };
  }
  if (h) {
    return { says: <p>{h.name} will see {r.family.name}{h.families.length > 0 && <> as well as {listed(h.families.map((f) => f.name))}</>}{emailed}</p>,
      add: { label: `Add ${h.name} to this family${h.families.length ? " too" : ""}`, samePerson: h.id, before: false } };
  }
  return { says: <p>{r.name} will see this family&apos;s students, forms and payments{r.welcomes ? ", and will get an email to set up their sign-in." : ". Welcome emails are off, so they won't get an email."}</p>,
    add: { label: `Add ${r.name}`, samePerson: null, before: false } };
}

/**
 * One parent's request for another guardian (docs/superpowers/specs/2026-12-21-guardian-requests-design.md, section 3):
 * who they asked for and what the portal knows of that address, the family's guardians now, and the two answers. Opened
 * by the request's own id, and audited before anything is shown (openRequest()). An answered one says how it was answered.
 */
export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Roster.Family.ReadWrite");
  const { id } = await params;
  const r = await openRequest(id, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: "Roster.Family.ReadWrite" });
  if (!r) notFound();
  const opens = can(ctx.effective, "Roster.Read"); // a family's page is behind it
  const openFamily = (f: Pick<RequestShown["family"], "id" | "name">) => (opens ? <Link key={String(f.id)} className="link-line" href={familyPage(f.id)}>Open {f.name}</Link> : null);
  const waiting = r.state === "waiting";
  const { says, add } = adding(r);
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={waiting ? `Add ${r.name} to ${r.family.name}?` : `${r.name}, for ${r.family.name}`} back={{ href: "/staff/roster/requests", label: "Back to Requests" }}
        lede={<>{r.asker.name} asked on <LocalTime iso={r.askedAt.toISOString()} dateOnly />.</>} />}>
        {!waiting && r.answer ? (
          <Card title="Answered" titleId="answer-h">
            <p>{r.state === "taken_back" ? <>{r.asker.name} took it back</> : <>{r.state === "added" ? "Added" : "Declined"} by {r.answer.by}</>} on <LocalTime iso={r.answer.at.toISOString()} dateOnly />.</p>
            {r.answer.note && <KeyValue items={[{ key: "note", label: "Note, for staff only", value: r.answer.note }]} />}
            {openFamily(r.family)}
          </Card>
        ) : (
          <>
            <Card title="Who they asked for" titleId="who-h">
              <List><ListRow title={r.name} meta={`${r.email}. ${holderWords(r.holder)}`}
                action={r.holder && opens && r.holder.families.length > 0 ? <>{r.holder.families.map(openFamily)}</> : undefined} /></List>
            </Card>
            <Card title="Guardians now" titleId="now-h" description={openFamily(r.family) ?? undefined}>
              {r.guardians.length === 0 ? <EmptyState title="This family has no guardians now." />
                : <List>{r.guardians.map((g) => <ListRow key={g.id} title={g.name} meta={g.email} />)}</List>}
            </Card>
            {says}
            <AnswerRequest add={add && { label: add.label, act: addRequestedGuardianAction.bind(null, r.id, add.samePerson, add.before) }} decline={declineRequestAction.bind(null, r.id)}
              declineSays={r.asker.mailed ? `${r.asker.name} will get an email saying the club didn't add ${r.name}.` : `${r.asker.name} can't sign in to this family now, so they won't get an email.`} />
          </>
        )}
      </PageAnswer>
    </main>
  );
}
