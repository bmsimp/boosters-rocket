import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { openRequest, type Holder, type RequestShown } from "@/lib/parents/guardian-request-answers";
import { can } from "@/lib/permissions/effective";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, EmptyState, KeyValue, LinkButton, List, ListRow, LocalTime, Notice, PageHeader } from "@/app/components/ui";
import { familyPage } from "@/app/staff/(app)/family-pages";
import { BLOCKED_WORDS, INACTIVE_WORDS, listed } from "@/app/staff/(app)/parents/guardian-words";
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
  if (h?.blocked) return { says: <Notice tone="warning" live="none">{BLOCKED_WORDS}</Notice>, add: null };
  if (!r.family.active && !h?.here) return { says: <Notice tone="warning" live="none">{INACTIVE_WORDS}</Notice>, add: null };
  if (h?.here) return { says: <p>{h.name} can see this family already. Marking the request as added changes nothing for them.</p>, add: { label: "Mark as added", samePerson: h.id, before: false } };
  const emailed = h?.welcomed ? "." : { now: ", and will get an email to set up their sign-in.", later: ". They'll get an email to set up their sign-in once parent sign-ins are on.",
    off: ". Welcome emails are off, so they won't get an email." }[r.welcomes];
  if (h?.before) {
    return { says: <Notice tone="warning" live="none">The club ended {h.name}&apos;s place in this family before. Adding them gives it back{emailed}</Notice>,
      add: { label: `Add ${h.name} back to this family`, samePerson: h.id, before: true } };
  }
  if (h) {
    return { says: <p>{h.name} will see {r.family.name}{h.families.length > 0 && <> as well as {listed(h.families.map((f) => f.name))}</>}{emailed}</p>,
      add: { label: `Add ${h.name} to this family${h.families.length ? " too" : ""}`, samePerson: h.id, before: false } };
  }
  return { says: <p>{r.name} will see this family&apos;s students, forms and payments{emailed}</p>,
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
  const openFamily = (f: Pick<RequestShown["family"], "id" | "name">) => (opens ? <LinkButton key={String(f.id)} variant="outlined" size="sm" href={familyPage(f.id)}>Open {f.name}</LinkButton> : null);
  const waiting = r.state === "waiting";
  const { says, add } = adding(r);
  // Each of the holder's own families, and, to unblock them, their page.
  const links = r.holder ? [...r.holder.families.map(openFamily).filter((l) => l !== null),
    ...(r.holder.blocked && can(ctx.effective, "Parents.ReadWrite") ? [<LinkButton key="person" variant="outlined" size="sm" href={`/staff/parents/${r.holder.id}`}>Open {r.holder.name}</LinkButton>] : [])] : [];
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={waiting ? `Add ${r.name} to ${r.family.name}?` : `${r.name}, for ${r.family.name}`} back={{ href: "/staff/roster/requests", label: "Back to Requests" }}
        lede={<>{r.asker.name} asked on <LocalTime iso={r.askedAt.toISOString()} dateOnly />.</>} />}>
        {!waiting && r.answer ? (
          <Card title="Answered" titleId="answer-h" actions={openFamily(r.family) ?? undefined}>
            <p>{r.state === "taken_back" ? <>{r.asker.name} took it back</> : <>{r.state === "added" ? "Added" : "Declined"} by {r.answer.by}</>} on <LocalTime iso={r.answer.at.toISOString()} dateOnly />.</p>
            {r.answer.note && <KeyValue items={[{ key: "note", label: "Note, for staff only", value: r.answer.note }]} />}
          </Card>
        ) : (
          <>
            <Card title="Who they asked for" titleId="who-h">
              <List><ListRow title={r.name} meta={[r.email, holderWords(r.holder)]} detail={links.length > 0 ? <div className="row-actions">{links}</div> : undefined} /></List>
            </Card>
            <Card title="Guardians now" titleId="now-h" actions={openFamily(r.family) ?? undefined}>
              {r.guardians.length === 0 ? <EmptyState title="This family has no guardians now." />
                : <List>{r.guardians.map((g) => <ListRow key={g.id} title={g.name} meta={g.email} />)}</List>}
            </Card>
            <AnswerRequest says={<>
              {says}
              {add && r.family.held && <Notice tone="warning" live="none">This family&apos;s sign-ins are held, so {r.holder?.name ?? r.name} can&apos;t sign in until they&apos;re let in on the family&apos;s page.</Notice>}
            </>} add={add && { label: add.label, act: addRequestedGuardianAction.bind(null, r.id, add.samePerson, add.before) }} decline={declineRequestAction.bind(null, r.id)}
              declineSays={r.asker.mailed ? `${r.asker.name} will get an email saying the club didn't add ${r.name}.` : `${r.asker.name} can't sign in to this family now, so they won't get an email.`} />
          </>
        )}
      </PageAnswer>
    </main>
  );
}
