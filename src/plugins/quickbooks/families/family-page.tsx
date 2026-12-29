// Link, not <a>, for /staff/roster below: the no-html-link-for-pages lint rule treats it as the dynamic /staff/roster/[id] route.
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { loadRosterPage, familyEntry, type RecordStudent } from "@/plugins/quickbooks/books/queries";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { familyCover, guardianCustomers, guardianStandings, heldCustomerOffered, isDetailsSend, moveTargets, studentsBeingMade, versionsOf } from "@/plugins/quickbooks/writes/writes";
import { endedLinksHeld, type EndedHeld } from "@/plugins/quickbooks/links/ended-links";
import { comparableContacts, loadOpenWrites } from "@/plugins/quickbooks/writes/queue";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { LET_THEM_IN, returnWords } from "@/lib/families/active-again";
import { familyContact, familySignins } from "@/lib/parents/directory";
import { PageAnswer } from "@/app/components/page-answer";
import { whoseDetails } from "@/lib/parents/my-family";
import type { ContactForm } from "@/lib/parents/contact-fields";
import { DetailsForm, ReleaseHoldControl } from "@/app/staff/(app)/parents/forms";
import { releaseSigninHoldAction } from "@/app/staff/(app)/parents/actions";
import { signinHoldOf } from "@/lib/parents/guardians";
import { studentsRuleInForce } from "@/lib/parents/sessions";
import { DisconnectedNotice, Freshness } from "@/plugins/quickbooks/families/freshness";
import { CreateInQuickBooks, FamilyChanges, MemberChanges, MoveStudents, PortalChanges, Waiting, type MovableStudent } from "@/plugins/quickbooks/families/changes";
import { activateStudentAction, moveAction } from "@/app/staff/(app)/roster/write-actions";
import { MakeFamilyActive } from "@/app/staff/(app)/roster/portal-changes";
import { ActivateStudentButton } from "@/app/staff/(app)/roster/write-forms";
import { StudentMenu } from "@/app/staff/(app)/roster/[id]/student-menu";
import { saveFamilyDetailsAction } from "@/plugins/quickbooks/families/write-actions";
import { offers } from "@/plugins/quickbooks/books/operations";
import { booksKeepNoStudents } from "@/plugins/quickbooks/writes/writes";
import { placeWords } from "@/plugins/quickbooks/books/place";
import type { Cust, Family } from "@/plugins/quickbooks/books/model";
import { Card, type Column, DataTable, EmptyState, KeyValue, LinkButton, LocalTime, Notice, PageHeader, StatusBadge, type Tone } from "@/app/components/ui";
import { Elsewhere, SignIns } from "@/app/staff/(app)/roster/[id]/family-parts";
import { familyLent } from "@/app/staff/(app)/roster/[id]/family-lent";
import { familyStoreOrders } from "@/app/staff/(app)/roster/[id]/family-store";
import { messageFamily } from "@/app/staff/(app)/roster/[id]/message-family";
import { studentGroups } from "@/app/staff/(app)/roster/[id]/student-groups";


/** A customer's own standing in QuickBooks, or that there is none for a record. */
const standing = (c: Cust | null) => (c === null ? "No customer" : c.active ? "Active" : "Inactive");
/**
 * A student record's standing in QuickBooks: its customer's under this family; or, for a record whose linked customer
 * QuickBooks has elsewhere (since stage 3's slice 9c the two can disagree), where that is, in the words the accounting
 * links screen says it in too (placeWords(), src/plugins/quickbooks/books/place.ts): under another family, under no customer, under
 * one that is no family here, no longer a student customer, or gone. QuickBooks text, as text. A record with no link
 * whose customer from before an unlink is still in the books (`held`, endedLinksHeld(): stage 4's slice M3b2) says so.
 * An inactive record with no link has no customer, and says under it that it is inactive in the portal.
 */
const studentStanding = (s: RecordStudent, held: ReadonlyMap<AppStudentId, EndedHeld>): Standing => (s.customer ? { tone: standingTone(s.customer), words: standing(s.customer) }
  : s.place ? { tone: "due", words: placeWords(s.place) }
  : s.linked ? { tone: "due", words: "Not under a family in QuickBooks" } : !s.active ? { tone: "neutral", words: "No customer", detail: "Inactive in the portal" } : held.has(s.id) ? { tone: "due", words: "Not linked: their customer from before an unlink is still in the books" }
  : { tone: "neutral", words: "No customer" });
/** A customer's standing as a badge's tone: active, or inactive or none. */
const standingTone = (c: Cust | null): Tone => (c !== null && c.active ? "done" : "neutral");

/** A row's standing in QuickBooks as a status badge (its tone and words), with what follows from it on a line under it. */
type Standing = { tone: Tone; words: string; detail?: ReactNode };
/** One row of a people table: a record's name (a student's) or a customer's (a parent's, a member's), with what QuickBooks holds for them. */
type Person = { key: string; name: string; customer: Cust | null; standing?: Standing; groups?: ReactNode; change?: ReactNode };
const ofCustomer = (c: Cust): Person => ({ key: c.qboId, name: c.displayName, customer: c });

/**
 * The people under the family (or the member alone), as a table: a name per row, then what QuickBooks holds for them.
 * Names, emails and phones are QuickBooks text, shown as text only. A student's groups (`groups`) and
 * a row's own press (`change`) each have a column where any row has one.
 */
function People({ id, title, noun, people, contact, empty }: { id: string; title: string; noun: string; people: Person[]; contact: boolean; empty: string }) {
  const columns: Column<Person>[] = [
    { key: "name", header: noun, rowHeader: true, cell: (p) => p.name },
    ...(contact ? [
      { key: "email", header: "Email", cell: (p: Person) => p.customer?.email ?? "No email address" },
      // QuickBooks' own copy, from the roster cache. A guardian's phone and mailing address are the portal's own (stage
      // 3's slice 11a), changed by the guardian or by staff (on the person's page, or this page's own details in books with
      // no parent type, slice 11c), and each change is sent to their record in QuickBooks after the save (or kept on
      // Reconciliation): this column is what QuickBooks holds.
      { key: "phone", header: "Phone in QuickBooks", cell: (p: Person) => p.customer?.phone ?? "No phone number" },
    ] : []),
    ...(people.some((p) => p.groups !== undefined) ? [{ key: "groups", header: "Groups", cell: (p: Person) => p.groups }] : []),
    { key: "status", header: "In QuickBooks", cell: (p) => {
      const st = p.standing ?? { tone: standingTone(p.customer), words: standing(p.customer) };
      return <><StatusBadge tone={st.tone}>{st.words}</StatusBadge>{st.detail ? <span className="when">{st.detail}</span> : null}</>;
    } },
    ...(people.some((p) => p.change) ? [{ key: "change", header: "Change", quiet: true, cell: (p: Person) => p.change ?? null }] : []),
  ];
  return (
    <Card title={title} titleId={id}>
      {people.length === 0 ? <EmptyState title={empty} />
        : <DataTable caption={title} captionHidden columns={columns} rows={people} rowKey={(p) => p.key} />}
    </Card>
  );
}

/**
 * A family whose sign-ins a take from the books held (stage 4's slice M4b): who held it and when, why, whether its
 * guardians would count at the gate once let in (`wouldCount`, or why not), and, for staff who may change families
 * (`release`), the one press that lets every open guardian of it sign in at once, with their names and count. Nobody
 * else gets the press; a parent is shown nothing of the hold. Names are people's, shown as text.
 */
function SigninHold({ name, hold, notNow, guardians, release }: { name: string; hold: { at: string; by: string | null }; notNow: string | null; guardians: string[];
  release: (() => Promise<{ ok: true; message: string } | { ok: false; errors: string[] }>) | null }) {
  const them = `${guardians.length === 1 ? "1 guardian" : `${guardians.length} guardians`}, ${guardians.join(", ")}`;
  // "At once" only while nothing else keeps them out (`notNow` null); otherwise once what the Notice says no longer stands.
  const who = guardians.length === 0 ? "It has no open guardian who isn't blocked now."
    : notNow === null ? `Every open guardian of it can then sign in to it at once, while parent sign-ins are on: ${them}.`
    : `Every open guardian of it can then sign in to it once what keeps them out above no longer stands: ${them}.`;
  return (
    <Card title="Sign-ins held" titleId="entry-hold-h">
      <Notice tone="warning" live="none">
        {name}&apos;s guardians can&apos;t sign in to it now. It was made active again from the books on the accounting links screen (the family, or one of its students),
        {hold.by ? ` by ${hold.by},` : ""} on <LocalTime iso={hold.at} />, and its sign-ins were held then, until someone who may change families lets its guardians in.
        {" "}{notNow === null ? "Once let in, they count at once: the family is active and nothing else keeps them out." : `Even once let in, they can't sign in yet: ${notNow}.`}
      </Notice>
      {release !== null && <><p>Let its guardians sign in ends the hold. {who}</p><ReleaseHoldControl release={release} /></>}
    </Card>
  );
}

/**
 * The family's phone and mailing address as the portal holds them (stage 3's slice 11c), in books where they are each
 * family's (no parent type, flat books included), shared by its guardians: shown only to a reader who may change
 * families or see parents' details, and the form only to one who may change families, for an active family record.
 * QuickBooks' copy is shown only in Reconciliation's compare view of a kept difference, audited there.
 */
function FamilyDetails({ familyId, details, editable }: { familyId: AppFamilyId; details: ContactForm; editable: boolean }) {
  const v = details.values;
  const address = [v.line1, v.line2, v.city, [v.region, v.postalCode].filter(Boolean).join(" "), v.country].filter(Boolean).join(", ");
  return (
    <Card title="Phone and mailing address" titleId="entry-details-h">
      <p>Shared by its guardians.{editable && " A change here is also sent to QuickBooks."}</p>
      {editable ? <DetailsForm initial={details} sentTo="QuickBooks" act={saveFamilyDetailsAction.bind(null, String(familyId))} />
        : <KeyValue items={[{ key: "phone", label: "Phone", value: v.phone || "None" }, { key: "address", label: "Mailing address", value: address || "None" }]} />}
    </Card>
  );
}

/**
 * A family's page while QuickBooks is on (the slot `staff.familyPages`, slice P7 moved it here from its page,
 * src/app/staff/(app)/roster/[id]/page.tsx, which guards it and finds the family's record first): the family with what
 * QuickBooks holds for it, its links and the changes to send there.
 */
export async function quickbooksFamilyPage({ ctx, familyId }: { ctx: StaffCtx; familyId: AppFamilyId }) {
  // The tag first: the roster the page then shows is that company's or a later one, never an earlier one.
  const rosterTag = await currentRosterTag();
  const page = await loadRosterPage(); // one load, so the entry and the freshness notes describe the same snapshot
  // The family as the app keeps it, with its students, and what QuickBooks holds for its customer from that same roster.
  const entry = await familyEntry(page, familyId);
  const admin = can(ctx.effective, "Settings.QuickBooks.ReadWrite");
  if (!entry) notFound();
  const fam = entry.family, customer = fam.customer;
  // A staff read of family data (spec §5): recorded before anything is shown, naming the app's family.
  await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "roster.family.read", permission: "Roster.Read",
    targetType: "family", targetId: String(familyId), ip: ctx.ip });
  const links = can(ctx.effective, "Parents.ReadWrite");
  const changesGuardians = can(ctx.effective, "Roster.Family.ReadWrite");
  const signins = await familySignins(familyId);
  const groups = await studentGroups({ ctx, familyId });
  // A hold on its sign-ins after a take from the books (stage 4's slice M4b): one query, and the students rule only when held.
  const hold = await signinHoldOf(familyId);
  const holdNotNow = hold === null ? null : !fam.active ? "the family is inactive in the portal"
    : (await studentsRuleInForce()) && !fam.students.some((s) => s.active) ? "the family has no active student, and the club asks for one" : null;
  const signinStandings = await guardianStandings(signins.map((s) => ({ guardianId: s.guardianId, familyId, name: s.name, open: s.open })));
  // The Parent customers a portal guardian is linked to (stage 3's slice 9h): shown as theirs, with no forms here.
  const ofGuardians = await guardianCustomers(fam.parents.map((p) => p.qboId), familyId);
  const waiting = await loadOpenWrites({ familyId, showAmounts: can(ctx.effective, "Finance.Balance.Read") });
  // Its kept contact changes the compare view would show now (its own rule), linked for a reader who may open it.
  const compareIds = can(ctx.effective, "Parents.ReadWrite")
    ? await comparableContacts(waiting.flatMap((w) => (w.state === "refused" && w.write.op === "contact" ? [w.id] : []))) : new Set<string>();
  // The family's own phone and mailing address (stage 3's slice 11c), in books where they are each family's: never to a
  // reader holding Roster.Read alone, who sees no portal phone or address (as on Reconciliation).
  const familyDetails = page.shape !== null && whoseDetails(page.shape) === "family"
    && (can(ctx.effective, "Roster.Family.ReadWrite") || can(ctx.effective, "Parents.ReadWrite")) ? await familyContact(familyId) : null;
  // Changes are offered to staff who may make them, while QuickBooks is connected: a linked record's rename and
  // make-inactive send its kind and the app's id, the family action the family's app id and a stamp of whom it covers,
  // and only a Parent customer's forms carry a version and a QuickBooks id (stage 3's slice 9g); a family the roster
  // lists no customer for is offered none, nor is a family whose own record is inactive in the portal (the actions
  // refuse one too).
  const canChange = can(ctx.effective, "Roster.Family.ReadWrite") && page.connected && page.shape !== null && fam.active;
  // The family's own create waiting or stuck on the queue (stage 3's slice 9d): nothing else is changed on it meanwhile.
  // A change QuickBooks refused that the portal kept (stage 3's slice 9e) is listed, and blocks nothing.
  const open = waiting.filter((w) => w.state !== "refused");
  const making = !fam.linked && open.some((w) => w.write.op === "create" && (w.write.role === "family" || w.write.role === "member"));
  // A family with no link, and students with none, are changed in the portal only, connected or not (stage 3's slice 9d),
  // on a roster of the portal's company (changeInPortal() refuses one whose cache names none).
  const changesHere = can(ctx.effective, "Roster.Family.ReadWrite") && page.shape !== null && fam.active && !making && rosterTag !== "none";
  // Made active again in the portal only (issue #254): an inactive family with no link, or an inactive student with none
  // in an active family, linked or not. A linked one comes back through QuickBooks and Accounting links.
  const mayReturn = changesGuardians && page.shape !== null && rosterTag !== "none" && !making;
  const familyReturns = mayReturn && !fam.active && !fam.linked;
  const gone = fam.students.filter((s) => !s.active && !s.linked);
  const returning = familyReturns || (mayReturn && fam.active && gone.length > 0) ? await returnWords(familyId, LET_THEM_IN) : null;
  // A student whose own create is waiting or stuck on the queue is changed nowhere meanwhile, and not made again.
  const beingMade = await studentsBeingMade(fam.students.filter((s) => s.active).map((s) => s.id));
  const hereStudents = fam.students.filter((s) => s.active && !s.linked && !beingMade.has(String(s.id)));
  const studentType = page.shape?.kind === "layered" && page.shape.studentTypeId !== null;
  // What an unlink left (stage 4's slice M3b2): the family's, and each active student's with no link, ended link whose
  // customer the books still hold, read once (endedLinksHeld(): two queries, none when both lists are empty), and for the
  // family's, whether Accounting links can offer that customer (heldCustomerOffered(): three more, only for such a
  // family). Guardians' are said by their standings (guardianStandings(), which reads every row's at once: two more).
  const held = await endedLinksHeld({ families: fam.linked || !fam.active ? [] : [familyId], students: fam.students.filter((s) => s.active && !s.linked).map((s) => s.id) });
  const heldFamily = held.families.get(familyId) ?? null;
  const heldOffered = heldFamily !== null && (await heldCustomerOffered(heldFamily.customerId));
  const linker = can(ctx.effective, "Accounting.Link.ReadWrite");
  const relink = linker && heldOffered ? <LinkButton variant="outlined" href="/staff/links">Link it again on Accounting links</LinkButton> : null;
  const message = messageFamily({ ctx, familyId, active: fam.active });
  // A student's row: Choose groups, or Make active again for one kept in the portal alone. Where the page's rows hold
  // both, every row that has either gets the one menu; where they hold one of them, that button stays as it is.
  const choosing = fam.students.some((s) => groups.choose({ id: String(s.id), name: s.name, active: s.active }) !== null);
  const comesBack = (active: boolean, linked: boolean) => Boolean(returning && fam.active && !active && !linked);
  const back = fam.students.some((s) => comesBack(s.active, Boolean(s.linked)));
  const studentPress = (s: { id: string; name: string; active: boolean }, linked: boolean) => {
    const activate = comesBack(s.active, linked) ? { opens: returning!.student, act: activateStudentAction.bind(null, rosterTag, s.id) } : null;
    if (!activate && groups.choose(s) === null) return undefined;
    return choosing && back ? <StudentMenu student={s} groups={groups} choosing back activate={activate} />
      : activate ? <ActivateStudentButton name={s.name} {...activate} /> : groups.choose(s);
  };
  // "Create in QuickBooks and link": for an active family with no link, or with active students with none (where the
  // books have a student type) under a customer QuickBooks holds as an active family, to staff who may change families
  // and link them to accounting (createInQuickBooksAndLink() refuses one under an inactive customer). Never for a family
  // or a student whose customer from before an unlink is still in the books: they are linked again on Accounting links
  // (the action refuses the family and leaves such a student out all the same).
  const toCreate = hereStudents.filter((s) => !held.students.has(s.id));
  const notOffered = hereStudents.flatMap((s) => { const was = held.students.get(s.id); return was ? [{ name: s.name, customer: was.customerName }] : []; });
  const toMake = (!fam.linked && heldFamily === null) || (studentType && toCreate.length > 0 && customer !== null && customer.active);
  const inQuickBooks: Family | null = customer === null ? null
    : { customer, students: fam.students.flatMap((s) => (s.customer ? [s.customer] : [])), parents: fam.parents };
  // Students whose record is inactive are offered nothing that would send. One QuickBooks has under another family is
  // moved like any other (stage 3's slice 9f): the page says where QuickBooks has them (studentStanding()).
  const inactiveRecords = new Set(fam.students.flatMap((s) => (!s.active && s.customer ? [s.customer.qboId] : [])));
  const records = inQuickBooks ? [inQuickBooks.customer, ...inQuickBooks.students, ...inQuickBooks.parents] : [];
  // Each linked record by its customer, for the renames saved in the portal first (by the app's id, from the portal's own name).
  const linkedRecords = new Map<string, { kind: "family" | "student"; id: string; name: string }>(inQuickBooks ? [
    [inQuickBooks.customer.qboId, { kind: "family", id: String(familyId), name: fam.name }],
    ...fam.students.flatMap((s): [string, { kind: "student"; id: string; name: string }][] => (s.customer ? [[s.customer.qboId, { kind: "student", id: String(s.id), name: s.name }]] : [])),
  ] : []);
  const edit = canChange && inQuickBooks ? { rosterTag, versions: await versionsOf(records.map((r) => r.qboId)), familyId: String(familyId), records: linkedRecords,
    guardianCustomers: ofGuardians,
    // A guardian's phone, mailing address or sign-in email sent on blocks nothing (isDetailsSend(), as blocksOthers on the server).
    blocked: new Set(open.map((w) => (w.write.op === "create" || isDetailsSend(w.write) || !("qboId" in w.write) ? null : w.write.qboId)).filter((x): x is string => x !== null)),
    // A student with a move QuickBooks refused that the portal kept (slice 9f) isn't made inactive until it is sent or
    // given up (deactivateLinked() refuses it): their make-inactive is not offered, and the page says why.
    keptMoves: new Set(fam.students.flatMap((s) => (s.customer !== null && waiting.some((w) => w.state === "refused" && w.write.op === "move" && w.studentId !== null
      && String(w.studentId) === String(s.id)) ? [s.customer.qboId] : []))) } : null;
  // Who making the family inactive covers: everyone active under it in the cache, at any depth, sealed into the form's
  // action as a stamp (coverStamp()), never as ids or versions the browser sends back.
  const cover = edit && inQuickBooks && entry.kind === "family" ? await familyCover(inQuickBooks.customer.qboId) : null;
  // Moving a student (stage 3's slice 9f): saved in the portal first, for each active student of the family, linked or
  // not, to each of the portal's other active families, linked or not, by the app's ids: only the families a move can go
  // to, by the rule moveStudent() checks (moveTargets()), and none while a move out of this family can't go through. Not
  // while the family's own create waits, nor for a student whose own create, or another change, waits (moveStudent()
  // refuses them too).
  const moves = changesHere && page.shape !== null && entry.kind === "family" && offers(page.shape, "move_student");
  const moveTo = moves ? await moveTargets(familyId) : { refusedHere: null, families: [] };
  const movable: MovableStudent[] = moves ? fam.students.filter((s) => s.active).map((s) => ({ id: String(s.id), name: s.name,
    blocked: beingMade.has(String(s.id)) ? "Making this student in QuickBooks is still waiting on the queue, so they can't be moved for now."
      : open.some((w) => w.studentId !== null && String(w.studentId) === String(s.id)) || (s.customer !== null && open.some((w) => "qboId" in w.write && w.write.qboId === s.customer!.qboId))
        ? `A change to ${s.name} is still on its way to QuickBooks. They can be moved once it goes through or is given up on Reconciliation.` : null })) : [];
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={fam.name} back={{ href: "/staff/roster", label: "Back to the roster" }} actions={relink ? <>{relink}{message}</> : message} lede={<>{entry.kind === "family" ? "A family" : "A member"}{customer ? <> linked to its QuickBooks customer{customer.active ? "" : ", which is inactive there"}</>
        : !fam.linked && !fam.active ? " that is inactive in the portal, not linked to QuickBooks"
        : fam.linked ? ` the portal keeps, linked to a customer QuickBooks doesn't list as a ${entry.kind} now`
        : making ? " the portal keeps, not linked to QuickBooks yet: its customer is being made there"
        : heldFamily ? <> not linked to QuickBooks. It was linked to &ldquo;{heldFamily.customerName}&rdquo;, which is still in the books, so changes are saved here only</>
        : " in the portal only, not linked to QuickBooks. Changes are saved here only"}.{heldFamily === null ? null
          // Where Accounting links can't offer the customer (inactive in the books, under another customer or of another
          // type: the pool's rule, as the refusal says it, ENDED_HELD()), it is sorted out in QuickBooks first.
          : !heldOffered ? <> Accounting links can&apos;t offer &ldquo;{heldFamily.customerName}&rdquo; for it until it is sorted out in QuickBooks, where it may be inactive, under another customer or of another type. Then {linker
            ? <><Link href="/staff/links">link it again on Accounting links</Link>.</> : "someone who can link families links it again there."}</>
          : linker ? null
          : " Someone who can link families links it again on Accounting links."}</>} />}>
      {returning && familyReturns && <MakeFamilyActive familyId={String(familyId)} name={fam.name} noun={entry.kind} students={gone.map((s) => ({ id: String(s.id), name: s.name }))}
        linked={fam.students.filter((s) => !s.active && s.linked).map((s) => s.name)} signins={returning.family} rosterTag={rosterTag} />}
      <DisconnectedNotice page={page} admin={admin} />
      {entry.kind === "family" ? (
        <>
          <People id="entry-students-h" title="Students" noun="Student" people={fam.students.map((s) => ({ key: String(s.id), name: s.name, customer: s.customer, standing: studentStanding(s, held.students),
            groups: groups.names({ id: String(s.id), name: s.name, active: s.active }),
            change: studentPress({ id: String(s.id), name: s.name, active: s.active }, Boolean(s.linked)) }))} contact={false} empty="The portal holds no students for this family." />
          <People id="entry-parents-h" title="Parents in QuickBooks" noun="Parent" contact empty="QuickBooks lists no parents under this family."
            people={fam.parents.map((c) => ({ ...ofCustomer(c), standing: { tone: standingTone(c), words: standing(c), detail: <>{ofGuardians.get(c.qboId) === "own" ? "A portal guardian's own, changed through them"
              // Stage 4's slice M3c: a shared customer, or one only another family's guardian is linked to, is sorted out on
              // Accounting links by unlinking each guardian whose it isn't (and linking one of this family's where none is
              // left on it), and one no guardian is linked to is linked to one there; a link only for a reader who may link.
              : ofGuardians.get(c.qboId) === "other" ? <>Shared, or another family&apos;s guardian&apos;s, so nothing is sent for it. {edit ? "See the note under Change in QuickBooks" : <>Sort it out on {linker ? <Link href="/staff/links">Accounting links</Link> : "Accounting links"}</>}</>
              : ofGuardians.get(c.qboId) === "removed" ? "A removed guardian's own, left active as it has a balance. Adding them back uses it again"
              : <>No portal guardian is linked to it. Link one on {linker ? <Link href="/staff/links">Accounting links</Link> : "Accounting links, by someone who can link families"}</>}</> } }))} />
        </>
      ) : (
        <People id="entry-member-h" title="In QuickBooks" noun="Member" people={customer ? [ofCustomer(customer)] : []} contact empty="QuickBooks lists no customer for this member." />
      )}
      {/* Buy-outs for any linked family or member, active or not: one made inactive may still have one to close. A family
          with no link has none (a buy-out bills its linked customer) and its buy-outs page answers 404, so it gets no link
          (stage 3's slice 9d). What it owes only for a family linked to an active family customer: its page stands for no
          other (loadFamilyBalance()). */}
      <Elsewhere familyId={familyId} buyouts={fam.linked}
        money={entry.kind === "family" && fam.active && customer !== null && customer.active && can(ctx.effective, "Finance.Balance.Read")}
        season={entry.kind === "family" && fam.active && can(ctx.effective, "Season.Progress.Read")}
        credit={entry.kind === "family" && fam.active && can(ctx.effective, "Volunteer.Credit.ReadWrite")} />
      {await familyLent({ ctx, familyId })}
      {await familyStoreOrders({ ctx, familyId })}
      {familyDetails && <FamilyDetails familyId={familyId} details={familyDetails} editable={can(ctx.effective, "Roster.Family.ReadWrite") && fam.active} />}
      <Waiting items={waiting} compare={compareIds} />
      {edit && inQuickBooks && entry.kind === "family" && page.shape?.kind === "layered" && <FamilyChanges shape={page.shape} family={inQuickBooks} edit={edit} cover={cover} inactiveRecords={inactiveRecords} linker={linker} />}
      {moves && <MoveStudents students={movable} families={moveTo.families} refusedHere={moveTo.refusedHere} rosterTag={rosterTag} act={moveAction} />}
      {edit && inQuickBooks && entry.kind === "member" && page.shape && <MemberChanges member={inQuickBooks.customer} edit={edit} shape={page.shape} />}
      {changesHere && page.shape && <PortalChanges familyId={String(familyId)} name={fam.name} noun={entry.kind} unlinked={!fam.linked}
        addHere={entry.kind === "family" && booksKeepNoStudents(page.shape)}
        addStudents={offers(page.shape, "add_student")} students={hereStudents.map((s) => ({ id: String(s.id), name: s.name }))} rosterTag={rosterTag} />}
      {changesHere && toMake && <CreateInQuickBooks familyId={String(familyId)} name={fam.name} noun={entry.kind} unlinked={!fam.linked}
        students={studentType ? toCreate.map((s) => s.name) : []} notOffered={studentType ? notOffered : []} rosterTag={rosterTag} ready={page.connected && page.roster !== null}
        may={can(ctx.effective, "Accounting.Link.ReadWrite")}
        types={page.shape?.kind === "flat" ? page.shape.memberTypeIds.map((t) => ({ qboId: t, name: page.types.find((x) => x.qboId === t)?.name ?? "A member type" })) : []} />}
      {hold !== null && <SigninHold name={fam.name} hold={hold} notNow={holdNotNow} guardians={signins.filter((s) => s.open && s.kind !== "blocked").map((s) => s.name)}
        release={changesGuardians ? releaseSigninHoldAction.bind(null, String(familyId)) : null} />}
      <SignIns familyId={familyId} signins={signins} links={links} changes={changesGuardians} inQuickBooks={signinStandings}
        addable={!fam.active ? "This family is inactive in the portal, so nobody can be added to it."
          : making ? "Making this family in QuickBooks is still waiting on the queue, so nobody can be added to it for now." : null} />
      <Freshness page={page} admin={admin} />
      </PageAnswer>
    </main>
  );
}
