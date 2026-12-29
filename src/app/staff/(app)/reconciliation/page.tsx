import Link from "next/link";
import { requirePluginPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { loadRosterPage } from "@/plugins/quickbooks/books/queries";
import { BILL_NEEDS_BILLING, compareContact, compareEmail, isFamilyCreateItem, loadMadeAfterGivingUp, loadOpenWrites, TRY_AGAIN_NEEDS_LINKING, waitingWords, type ContactCompare, type GivenUpMadeView, type QueueView } from "@/plugins/quickbooks/writes/queue";
import { isUuid } from "@/lib/seasons/ids";
import { loadBalances } from "@/plugins/quickbooks/money/balances";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { readForReconciliation, type CustomerAim, type KeptPlace } from "@/plugins/quickbooks/links/mapping";
import { customersWithNoFamily, handful } from "@/plugins/quickbooks/books/no-family";
import { LocalTime } from "@/app/components/local-time";
import { DataTable, type Column } from "@/app/components/data-table";
import { Notice } from "@/app/components/notice";
import { PageAnswer } from "@/app/components/page-answer";
import { RowMenu, type RowEntry } from "@/app/components/row-menu";
import { WorthALook } from "../balances/worth-a-look";
import { OneButton } from "../seasons/forms";
import { giveUpAction, giveUpManyAction, linkMadeStudentAction, sendPortalValueAction, tryAgainAction, tryAgainManyAction } from "@/plugins/quickbooks/families/write-actions";
import { isBillWrite } from "@/plugins/quickbooks/bills/writes";
import { giveUpBillAction, tryBillAgainAction } from "@/plugins/quickbooks/bills/actions";
import { BulkSelect } from "@/app/components/ui/bulk-select";
import { BulkResults } from "@/app/components/ui/bulk-action";
import { GiveUpBulk, TryAgainBulk, type QueuePick } from "./bulk-presses";
import { CONTACT_AWAITS_READ, CONTACT_NOT_OFFERED, EMAIL_NOT_OFFERED, EMAIL_TOO_LONG, GUARDIAN_RENAME_TAKEN, GUARDIAN_TAKEN_NAME, guardianOf, keptRefusalWords, NAME_UNUSABLE, keptWordsFor, portalValueStamp,
  TAKEN_NAME_KEPT } from "@/plugins/quickbooks/writes/writes";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { BuyoutsToLook, EarlierCompanyBuyouts } from "./buyouts";
import { familyPage } from "@/app/staff/(app)/family-pages";
import { NO_FAMILY_WORDS } from "../links/no-family";
import { LinkButton, PageHeader } from "@/app/components/ui";

export const metadata = { title: "Reconciliation" };
export const dynamic = "force-dynamic";

/** What a short code means to staff. The code itself is shown beside it, for whoever looks into it further. */
const CODE_WORDS: Record<string, string> = {
  token_busy: "QuickBooks was busy with another request", http_429: "QuickBooks asked the portal to slow down", unreachable: "QuickBooks couldn't be reached",
  timeout: "QuickBooks didn't answer in time", bad_answer: "QuickBooks' answer couldn't be read", moved_on: "the record changed in QuickBooks since, so it wasn't sent again",
  gone: "the record is no longer on the roster",
  // The void of a store order's invoice with another total than its order's (src/plugins/quickbooks/store/writes.ts).
  invoice_gone: "QuickBooks doesn't list this invoice for the family",
  // A new store item (src/plugins/quickbooks/store/item-create.ts): checked just before it goes.
  other_item: "QuickBooks has an item by this name that doesn't match. If it's yours, make it match there and try again; if not, give this up and use another name",
  items_alike: "QuickBooks has more than one item like this by its name. Make all but the right one inactive there, then try again",
  item_in_category: "QuickBooks has this item in a category. If it's yours, take it out of the category there and try again; if not, give this up and use another name",
  item_tax: "QuickBooks has this item with the other sales tax. Change it there and try again, or give this up: the item then shows on Store items, hidden, after the next read",
  accounts_changed: "an account it names changed in QuickBooks. Give this up, press Read items from QuickBooks on Store items, and create it again",
  // A change to a store item (src/plugins/quickbooks/store/item-change.ts): read just before it goes.
  item_moved_on: "someone changed this item in QuickBooks since. Give this up, then check the item on Store items and change it again there",
  item_inactive: "the item is inactive in QuickBooks. Make it active there and try again, or give this up",
  // Retiring one, or bringing it back (src/plugins/quickbooks/store/item-retire.ts): checked just before it goes.
  item_unpaid: "it is on an order that isn't paid yet. Try again once every such order is paid or closed, or give this up",
  item_in_group: "it is a size in a group now. Ungroup the sizes on Store items, then try again, or give this up",
  item_counted: "QuickBooks still counts some of these. Set the count to 0 there, then try again, or give this up",
  item_no_price: "it has no price in QuickBooks. Give this up, then make it active and give it a price there: it shows on Store items, hidden, after the next read",
  item_not_found: "QuickBooks doesn't have this item any more. Give this up",
  fault_5010: "the record changed in QuickBooks since", fault_6240: "the name is taken in QuickBooks",
  // Making someone inactive (src/plugins/quickbooks/writes/writes.ts): never sent while they have any balance, and what QuickBooks refused, in words.
  open_balance: "they owe something in QuickBooks, so they weren't made inactive: it has to be paid or written off there first, then give this up and ask again",
  credit_balance: "they have a credit in QuickBooks, so they weren't made inactive: it has to be used or refunded there first, then give this up and ask again",
  fault_6220: "QuickBooks says there is a balance on their account: it has to be settled there first (paid or written off, or a credit used or refunded)",
  fault_800: "QuickBooks won't make it inactive while customers under it are still active",
  not_the_customer: "QuickBooks answered about another record, so nothing was sent",
  no_balance: "QuickBooks didn't say what they owe, so nothing was sent",
  // QuickBooks took it, or may have, and the portal finishes it on its side after its next read (src/plugins/quickbooks/writes/queue.ts).
  cache_failed: "QuickBooks made the change, but the portal couldn't take it in at the time: it finishes it after its next read of QuickBooks, sending nothing again",
  answer_other: "QuickBooks answered about another record, so the portal looks for the change after its next read of QuickBooks, sending nothing again",
  made_unmatched: "QuickBooks made a customer for it, but not under the name, family and type sent, so it won't be sent again: check it in QuickBooks, then give it up",
  finish_failed: "QuickBooks has the change, but the portal couldn't finish it on its side: it tries again later",
  // A family saved in the portal first, whose customer QuickBooks made, found linked to another family meanwhile (stage 3's slice 9d).
  customer_has_family: "QuickBooks made the customer, but another family in the portal is linked to it already, so this family was left unlinked and nothing will be sent again: check both in QuickBooks, then give this up",
  family_has_customer: "QuickBooks made the customer, but this family in the portal was linked to another customer meanwhile, so the new customer was left with no family and nothing will be sent again: check both in QuickBooks, then give this up",
  // A guardian's Parent customer (stage 3's slice 9h): found made, by its name, as a customer another guardian row in the portal, open or removed, is linked to already.
  customer_has_guardian: "QuickBooks has a Parent customer of that name, but another guardian in the portal (one of this family's now, or one removed, who takes it back if reinstated) is linked to it already, so this guardian was left unlinked and nothing will be sent again: check it in QuickBooks, then give this up",
  email_too_long: "the person's sign-in address is longer than QuickBooks takes, so no Parent customer was made for them",
  name_unusable: "the person's name can't be used in QuickBooks, so no Parent customer was made for them: rename them on their page",
  // A person's sign-in email sent on (stage 3's slice S11e), held back by the portal.
  email_differs: "QuickBooks' email field doesn't hold the sign-in address the portal last knew where the portal reads it, or that address is another person's sign-in now, so the new one wasn't sent over it",
  email_already_there: "QuickBooks' email field holds the new address already, beside the old one, so nothing was sent",
};
const codeWords = (code: string | null) => (code === null ? null
  : CODE_WORDS[code] ?? (/^http_5\d\d/.test(code) ? "QuickBooks had a problem of its own" : /^token_/.test(code) ? "the portal couldn't get a key to QuickBooks" : "QuickBooks refused it"));

/** Give up, the last entry of a change's menu: the same words as on Accounting links (LinkGiveUp). Its answer is the page's, as the change goes. */
const giveUpEntry = (i: QueueView, off = false): RowEntry => ({ key: "give-up", label: "Give up on this change", danger: true, off, onPage: true, act: (isBillWrite(i.write) ? giveUpBillAction : giveUpAction).bind(null, i.id),
  ask: { title: `Give up on this change: ${i.words}?`, busyLabel: "Giving up…", consequence: "The portal keeps its own value, and the books keep what they have.", reason: { label: "Why? (kept in the audit log)", maxLength: 500 } } });

/**
 * The changes in one state, a row each: what, who asked and when, the tries, the last answer, and what can be done. A
 * bill's presses are for staff who may bill families (`mayBill`), whether or not they may change families.
 */
function Writes({ items, caption, canChange, mayLink, mayBill }: { items: QueueView[]; caption: string; canChange: boolean; mayLink: boolean; mayBill: boolean }) {
  // A family's create makes its customer and links it: only for staff who may link families to accounting (tryAgainNow()).
  const needsLinking = (i: QueueView) => isFamilyCreateItem(i.write) && !mayLink;
  const needsBilling = (i: QueueView) => isBillWrite(i.write) && !mayBill;
  const mayPress = (i: QueueView) => (isBillWrite(i.write) ? mayBill : canChange);
  const columns: Column<QueueView>[] = [
    { key: "what", header: "Change", rowHeader: true, cell: (i) => (
      <>{i.words}<span className="when">{i.state === "stuck" ? "Stuck: it won't be tried again until someone asks" : waitingWords(i)}</span>{i.moneyNote ? <span className="when">{i.moneyNote}</span> : null}
        {i.awaitsRead ? <span className="when">{CONTACT_AWAITS_READ}</span> : null}</>) },
    { key: "asked", header: "Asked", cell: (i) => <><LocalTime iso={i.askedAt} />{i.askedBy ? <span className="when">by {i.askedBy}</span> : null}</> },
    { key: "tries", header: "Tries", cell: (i) => (
      <>{i.tries} {i.tries === 1 ? "time" : "times"}, last <LocalTime iso={i.lastTriedAt} />{i.state === "waiting" && i.nextTryAt ? <span className="when">Next try <LocalTime iso={i.nextTryAt} /></span> : null}</>) },
    { key: "last", header: "Last time", cell: (i) => { const words = codeWords(i.lastCode);
      return <>{words ? `${words} (${i.lastCode})` : "No answer recorded"}{canChange && (needsLinking(i) || needsBilling(i)) && <span className="when">{needsBilling(i) ? BILL_NEEDS_BILLING : TRY_AGAIN_NEEDS_LINKING}</span>}{i.intuitTid ? <span className="when">Intuit reference: {i.intuitTid}</span> : null}</>; } },
    { key: "family", header: "Family", cell: (i) => (i.familyId ? <LinkButton variant="outlined" size="sm" href={familyPage(i.familyId)}>Open the family</LinkButton> : "None") },
    ...(items.some(mayPress) ? [{ key: "do", header: "What you can do", quiet: true, cell: (i: QueueView) => (
      <RowMenu label="Settle this change" context={i.words} entries={[
        { key: "again", label: "Try again now", off: !mayPress(i) || needsLinking(i), busy: "Asking…", onPage: true, act: (isBillWrite(i.write) ? tryBillAgainAction : tryAgainAction).bind(null, i.id) },
        giveUpEntry(i, !mayPress(i)),
      ]} />) }] : []),
  ];
  const table = <DataTable caption={caption} captionHidden columns={columns} rows={items} rowKey={(i) => i.id} select={canChange ? { label: (i) => i.words } : undefined} />;
  if (!canChange) return table;
  // Try again and Give up on many (src/lib/bulk.ts): each change ticked goes through the row's own press, in its own transaction.
  const picks: QueuePick[] = items.map((i) => ({ id: i.id, words: i.words,
    again: needsBilling(i) ? "skipped, as trying it again takes the permission to bill families" : needsLinking(i) ? "skipped, as trying it again takes the permission to link families to accounting" : "tried again within a minute",
    ...(needsBilling(i) ? { giveUp: "skipped, as giving up on it takes the permission to bill families" } : {}) }));
  return (
    <BulkSelect pageIds={items.map((i) => i.id)} noun={{ one: "change", many: "changes" }}
      actions={<><TryAgainBulk rows={picks} act={tryAgainManyAction} /><GiveUpBulk rows={picks} act={giveUpManyAction} /></>}>
      {table}
    </BulkSelect>
  );
}

/** Why a refused rename or move isn't offered "Send the portal's value", by what the cache shows (QueueView.notOffered). */
const NOT_OFFERED: Record<NonNullable<QueueView["notOffered"]>, string> = {
  taken: TAKEN_NAME_KEPT,
  inactive: "QuickBooks has this customer inactive, and the portal never makes a customer active again, so the portal's value isn't sent: give it up here, or make the customer active in QuickBooks first.",
  not_on_roster: "This customer isn't on the roster the portal last read from QuickBooks, so the portal's value isn't sent: look for the customer in QuickBooks, then give this up here.",
  create_family_first: "The family the student was moved to has no customer in QuickBooks yet, so there is nowhere to put them there. Create the family in QuickBooks first, with “Create in QuickBooks and link” on its page; the portal's move can be sent from here after that.",
  // A guardian's Parent customer create (stage 3's slice 9h) whose person's sign-in address is longer than QuickBooks takes.
  email_too_long: `${keptRefusalWords(EMAIL_TOO_LONG, null)} Give it up here: the guardian keeps their access in the portal.`,
  // One whose person's name QuickBooks can't take (nothing was sent): renaming the person takes its place.
  name_unusable: `${keptRefusalWords(NAME_UNUSABLE, null)} Or give it up here: the guardian keeps their access in the portal.`,
  // A kept change of a parent's phone and address whose record is no longer the one it is for (stage 3's slice 11b).
  ...CONTACT_NOT_OFFERED,
  // And of a person's sign-in email, or one whose address the person has changed again since (stage 3's slice S11e).
  ...EMAIL_NOT_OFFERED,
};
/**
 * A kept change of a parent's phone and address (stage 3's slice 11b): the list says in words which details differ and
 * whose (QueueView.words, keptWordsFor() with QueueView.differs), never the values. A holder of Parents.ReadWrite gets
 * "Compare the two", the same page for that one item (`?compare=<id>`), which is audited before it shows both, as text,
 * with "Send the portal's value" beside them; nobody presses it blind. Once the row's record is gone (the guardian
 * removed, the family made inactive) neither is shown, and no link is offered.
 */
const isContact = (i: QueueView) => i.write.op === "contact";
/**
 * A kept change of a person's sign-in email (stage 3's slice S11e) is compared the same way, offered to every reader of
 * this page for a Parent customer's own record or a flat member's (the lead's decision 5: that reader sees the
 * guardian's sign-in address and those records' email fields on the family's page already); the list says in words
 * why it didn't go through, never an address. A family customer's own field, in layered books with no parent type, is
 * shown on no page a reader of this one sees, so its compare view is offered only to staff who may see a person's
 * details (Parents.ReadWrite), as a kept phone and address is: emailMayCompare().
 */
const isEmail = (i: QueueView) => i.write.op === "email";
const emailMayCompare = (i: QueueView, mayCompare: boolean) => i.write.op === "email" && (i.write.role !== "family" || mayCompare);
/** Whether a kept item is compared before "Send the portal's value" is offered: a phone and address, or a sign-in email. */
const isCompared = (i: QueueView) => isContact(i) || isEmail(i);
/** Whether the reader may open the compare view of a kept item: not once the row's record is gone. */
const canCompare = (i: QueueView, mayCompare: boolean) => isCompared(i) && (isEmail(i) ? emailMayCompare(i, mayCompare) : mayCompare) && i.notOffered !== "record_gone" && i.notOffered !== "email_record_gone";
const compareHref = (i: QueueView) => `/staff/reconciliation?compare=${i.id}#writes-h`;
/** Both sides of the item being compared; for a reader with no menu on the row, the way to compare it. */
function ContactCell({ i, compared, link }: { i: QueueView; compared: ContactCompare | null; link: boolean }) {
  if (compared?.id === i.id) return <>
    <span className="when">{`QuickBooks has: ${compared.quickbooks}.`}</span>
    <span className="when">{`The portal has: ${compared.portal}.`}</span>
  </>;
  return link && <span className="when"><LinkButton variant="outlined" size="sm" href={compareHref(i)}>Compare the two</LinkButton></span>;
}
/** Where "Send the portal's value" isn't beside a kept contact change: it is offered only in its compare view. */
const COMPARE_FIRST = "Compare the two first: the portal's details are sent from there, beside what QuickBooks holds.";
const COMPARE_NEEDS = "Someone who may see parents' details can compare the two here and send the portal's details from there.";
/** Where "Send the portal's value" isn't beside a kept change of sign-in email: it too is offered only in its compare view. */
const COMPARE_EMAIL_FIRST = "Compare the two first: the person's sign-in email is sent from there, beside the email field QuickBooks holds.";
const COMPARE_EMAIL_NEEDS = "Someone who may see parents' details can compare the two here and send the person's sign-in email from there.";

/** Why "Send the portal's value" isn't offered for a refused item, by what it was: a guardian's taken name is the person's to rename (stage 3's slice 9h). */
const notOfferedWords = (i: QueueView): string | null => {
  if (i.mayResend || i.notOffered === null) return null;
  if (i.notOffered === "taken" && guardianOf(i.write) !== null) return i.write.op === "create" ? GUARDIAN_TAKEN_NAME : GUARDIAN_RENAME_TAKEN;
  return NOT_OFFERED[i.notOffered];
};

/**
 * The changes saved in the portal first that didn't go through (stage 3's slice 9e), a row each: what, why in words
 * saying who stopped it (QuickBooks, the portal holding it back, or the portal unable to send it; never a code), what
 * QuickBooks has now for a rename (the roster cache's name) or a move (the family the cache has the student under, with
 * whose invoices each family sees meanwhile: slice 9f), who asked and when, the family's page, and, for staff who
 * may change families, "Send the portal's value" (bound to what the row showed, sealed so a value the form sends back
 * that isn't it is refused) and "Give up". Such a change is never tried again by itself. Since stage 4's slice M5c (the
 * owner's decision of 2026-11-21: both places), one the accounting links screen shows beside its difference
 * (`onLinks`, keptOnLinksOf()) stays here whole, with one line saying it is shown there too and settled from either;
 * the link to that screen only for staff who may link families to accounting, who alone can open it (`linking`).
 */
function Refused({ items, canChange, compared, mayCompare, onLinks, linking }: { items: QueueView[]; canChange: boolean; compared: ContactCompare | null; mayCompare: boolean;
  onLinks: ReadonlyMap<string, KeptPlace>; linking: boolean }) {
  // Sending is offered only where it can go through: a name QuickBooks refused as taken is renamed on the family's page
  // instead (which takes its place, and is sent), a customer QuickBooks has inactive is never made active again by the
  // portal, one the roster doesn't hold isn't sent to, and a move into a family with no customer in QuickBooks waits
  // for that family to be made there. These words say so where it isn't.
  const instead = (i: QueueView) => notOfferedWords(i) ?? (!isCompared(i) || compared?.id === i.id ? null : isEmail(i) ? (emailMayCompare(i, mayCompare) ? COMPARE_EMAIL_FIRST : COMPARE_EMAIL_NEEDS) : mayCompare ? COMPARE_FIRST : COMPARE_NEEDS);
  const comparing = items.some(isCompared);
  const columns: Column<QueueView>[] = [
    { key: "what", header: "Change", rowHeader: true, cell: (i) => <>{i.words}<span className="when">{waitingWords(i)}</span>{i.moneyNote ? <span className="when">{i.moneyNote}</span> : null}
      {onLinks.has(i.id) && <span className="when">{alsoOnLinks(onLinks.get(i.id)!)}{" "}{linking
        ? <LinkButton variant="outlined" size="sm" href={onLinksHref(onLinks.get(i.id)!)}>See it on Accounting links<span className="visually-hidden">: {i.words}</span></LinkButton>
        : "Someone who can link families sees it there."}</span>}</> },
    { key: "why", header: "Why it didn't go through", cell: (i) => <>{keptWordsFor(i.write, i.lastCode, i.holds, i.differs, i.joined)}{isCompared(i)
      ? <ContactCell i={i} compared={compared} link={!canChange && canCompare(i, mayCompare)} /> : null}{canChange && instead(i) !== null && <span className="when">{instead(i)}</span>}</> },
    { key: "asked", header: "Asked", cell: (i) => <><LocalTime iso={i.askedAt} />{i.askedBy ? <span className="when">by {i.askedBy}</span> : null}</> },
    { key: "family", header: "Family", cell: (i) => (i.familyId ? <LinkButton variant="outlined" size="sm" href={familyPage(i.familyId)}>Open the family</LinkButton> : "None") },
    ...(canChange ? [{ key: "do", header: "What you can do", quiet: true, cell: (i: QueueView) => {
      // The press is bound to what the row shows (QueueView.shown); a kept contact change, or change of sign-in email, to
      // the digest of what its compare view showed (ContactCompare.shown).
      const shown = isCompared(i) ? compared?.shown ?? "" : i.shown;
      return (
        <RowMenu label="Settle this change" context={i.words} entries={[
          ...(comparing ? [{ key: "compare", label: "Compare the two", off: !canCompare(i, mayCompare) || compared?.id === i.id, href: compareHref(i) }] : []),
          { key: "send", label: "Send the portal's value", off: instead(i) !== null, busy: "Reading QuickBooks, then sending…", onPage: true, act: sendPortalValueAction.bind(null, i.id, shown, portalValueStamp(i.id, shown)) },
          giveUpEntry(i),
        ]} />);
    } }] : []),
  ];
  const table = <DataTable caption="Changes that didn't go through, kept in the portal" captionHidden columns={columns} rows={items} rowKey={(i) => i.id}
    select={canChange ? { label: (i) => i.words } : undefined} />;
  if (!canChange) return table;
  // Give up on many (src/lib/bulk.ts): a change kept in the portal is never tried again, so it offers no Try again.
  return (
    <BulkSelect pageIds={items.map((i) => i.id)} noun={{ one: "change", many: "changes" }}
      actions={<GiveUpBulk rows={items.map((i) => ({ id: i.id, words: i.words, again: "" }))} act={giveUpManyAction} />}>
      {table}
    </BulkSelect>
  );
}

/**
 * Where else a kept change is shown (slice M5c, KeptPlace), in one sentence: on Accounting links, in its family's row
 * beside its difference (or as one the roster's copy of QuickBooks has already), or on its inactive families' list;
 * settled from either page.
 */
function alsoOnLinks(p: KeptPlace): string {
  const where = "inactive" in p ? "with its family under Inactive in the portal, active in the books"
    : p.at === null ? "in its family's row, as a change the roster's copy of QuickBooks has already" : "in its family's row, beside its difference";
  return `It is also shown on Accounting links, ${where}: sent or given up on either page, it is settled on both.`;
}
const onLinksHref = (p: KeptPlace) => ("inactive" in p ? "/staff/links#links-inactive-h" : "/staff/links#links-list-h");

/**
 * The creates staff gave up here that QuickBooks made all the same (stage 3's slice 9d, the lead's decision): a given-up
 * change stays given up, so nothing in the portal is linked to the customer QuickBooks made, and no second one is made
 * for the record. A family's or member's, while the family the portal saved first is active with no family link, is
 * picked for that family on Accounting links (stage 4's slice M3a2: "Create a family from this" refuses it, `aims`),
 * with a link to its confirm step where it can be reached, or, where that family's row is Suggested for another
 * customer and offers no Pick, once it is left unlinked there; one the screen suggests for, or lists for, another
 * family is linked there; otherwise it is brought in from Customers with no family, on Accounting links since stage 4's
 * slice M6. Every reader is told the same, and
 * only a holder of the linking permission is given the link to Accounting links, which only they can open. A
 * student's sits under its family, so it is linked to the student here ("Link the student to it", for staff who may
 * change families and link them to accounting). Names are QuickBooks text, shown as text only.
 */
function MadeAfterGivingUp({ items, linking, canChange, rosterTag, aims }: { items: GivenUpMadeView[]; linking: boolean; canChange: boolean; rosterTag: string; aims: ReadonlyMap<string, CustomerAim> | null }) {
  const family = (m: GivenUpMadeView) => {
    const aim = aims?.get(m.customerQboId);
    const stop = "if it isn't wanted, make it inactive in QuickBooks.";
    // Aimed at nobody: the family saved first is inactive or linked already (or nothing can be suggested now), so it is brought in.
    if (aim === undefined) {
      return `A ${m.role} customer that no ${m.role} in the portal is linked to. ${linking ? "Bring it in with “Create a family” under Customers with no family on Accounting links"
        : "Someone who can link families can bring it in from Customers with no family on Accounting links"}, then make the ${m.role} the portal saved first inactive on its page; ${stop}`;
    }
    const ours = aim.why === "given_up" && m.familyId !== null && String(aim.families[0].id) === String(m.familyId);
    const pick = ours && aim.why === "given_up" && aim.pickable;
    const what = !ours ? `Accounting links suggests it for, or lists it as a possible customer of, ${handful(aim.families.map((f) => f.name))}, ${aim.families.length === 1 ? "a family" : "families"} the portal has: link it there to the family it is; ${stop}`
      : pick ? `if it is the ${m.role} the portal saved first, pick it for that ${m.role} on Accounting links; ${stop}`
      : `Accounting links suggests another customer for the ${m.role} the portal saved first. If that one is the ${m.role}'s, confirm it there; if this one is, leave the ${m.role} unlinked there first, then pick this one for it; ${stop}`;
    const at = !ours ? `/staff/links?status=${aim.why === "several" ? "several" : "suggested"}`
      : pick && /^\d{1,20}$/.test(m.customerQboId) ? `/staff/links?pick=${encodeURIComponent(String(m.familyId))}&customer=${m.customerQboId}#links-pick-h`
      : "/staff/links?status=suggested";
    return <>A {m.role} customer that no {m.role} in the portal is linked to. It isn&apos;t offered to bring in under Customers with no family: {what}
      {" "}{linking ? <LinkButton variant="outlined" size="sm" href={at}>{pick ? "Pick it on Accounting links" : "See it on Accounting links"}<span className="visually-hidden">: {m.name}</span></LinkButton>
        : "Someone who can link families does this on Accounting links."}</>;
  };
  const student = (m: GivenUpMadeView) => {
    const say = "A student customer that no student in the portal is linked to. If it is the student the portal saved first, link the two; if it isn't wanted, make it inactive in QuickBooks.";
    if (m.studentId === null) return say;
    if (!linking || !canChange || rosterTag === "none") return <>{say}<span className="when">Linking it takes the permissions to change families and to link them to accounting.</span></>;
    return <>{say}<OneButton label="Link the student to it" pendingLabel="Linking…" act={linkMadeStudentAction.bind(null, rosterTag, m.queueId)} /></>;
  };
  return (
    <section className="box" aria-labelledby="made-anyway-h"><h2 id="made-anyway-h">Made in QuickBooks after it was given up ({items.length})</h2>
      <p>These were given up while QuickBooks was still making them, and it made them. Nothing here is linked to them, and no second customer is made.</p>
      <DataTable caption="Each customer QuickBooks made for a change given up" captionHidden rows={items} rowKey={(m) => m.queueId} columns={[
        { key: "name", header: "In QuickBooks", rowHeader: true, cell: (m) => m.name },
        { key: "what", header: "What to do", cell: (m) => (m.role === "student"
          ? student(m)
          : family(m)) },
        { key: "family", header: "Saved first", cell: (m) => (m.familyPage ? <LinkButton variant="outlined" size="sm" href={familyPage(m.familyPage)}>Open the family</LinkButton> : "None") },
      ]} />
    </section>
  );
}

/**
 * What doesn't line up between the portal and QuickBooks, in one place (v1 spec §6.3, §8.3): staff changes still
 * waiting to reach QuickBooks or stuck, the roster's Needs attention list, for staff who may link families to
 * accounting how many customers no family is linked to, which are listed on Accounting links (stage 3's slice 10 listed
 * them here; stage 4's slice M6 moved them), and, for staff who may see money, the
 * families whose QuickBooks balance isn't what their invoices add up to. It lists many families, so opening it is not
 * audited as a read of one; each family's own page is, and so is the compare view of one kept change of a parent's phone
 * and address (`?compare=<id>`, stage 3's slice 11b), before anything of it is shown. Names are QuickBooks text, shown
 * as text only.
 */
export default async function ReconciliationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requirePluginPage("quickbooks", "Roster.Read");
  const sp = await searchParams;
  const money = can(ctx.effective, "Finance.Balance.Read");
  // Read before the roster, as every page that sends it does: a write refuses a page shown another company's roster.
  const rosterTag = await currentRosterTag();
  // A parent's phone and address are compared only by staff who may see a person's details (stage 3's slice 11b).
  const mayCompare = can(ctx.effective, "Parents.ReadWrite");
  const [writes, roster, balances, madeAnyway] = await Promise.all([loadOpenWrites({ showAmounts: money }), loadRosterPage(), money ? loadBalances() : Promise.resolve(null),
    loadMadeAfterGivingUp()]);
  // The one item asked to be compared: a uuid naming a kept contact change of the list, for a holder of Parents.ReadWrite,
  // or a kept change of sign-in email, for any reader of this page but a family customer's own field, only for a holder
  // of Parents.ReadWrite (stage 3's slice S11e, emailMayCompare()); anything else shows the list
  // as if none were asked. Audited (compareContact(), compareEmail()) before the page shows anything of it.
  const asked = typeof sp.compare === "string" && isUuid(sp.compare) ? sp.compare.toLowerCase() : null;
  const toCompare = asked ? writes.find((w) => w.id === asked && w.state === "refused" && ((mayCompare && isContact(w)) || emailMayCompare(w, mayCompare))) : undefined;
  const staff = { actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip };
  const compared = !toCompare ? null : isEmail(toCompare) ? await compareEmail(toCompare.id, { ...staff, mayReadFamilyField: mayCompare }) : await compareContact(toCompare.id, staff);
  const canChange = can(ctx.effective, "Roster.Family.ReadWrite"), mayBill = can(ctx.effective, "Finance.Invoices.ReadWrite");
  // How many customers no family is linked to, said with a link to Accounting links, where they are listed with
  // "Create a family from this" (stage 4's slice M6): only for staff who may link families to accounting.
  const linking = can(ctx.effective, "Accounting.Link.ReadWrite");
  const noFamily = linking ? await customersWithNoFamily() : null;
  // Which customers no family is linked to are meant for a family the portal has (stage 4's slice M3a2), read for anyone
  // shown a family's or member's create made after it was given up, whose words go by it. Since slice M5c the same one
  // read of the accounting links screen's basics says, for any kept change, whether that screen shows it too
  // (keptOnLinksOf()): read when either is needed, once.
  const stuck = writes.filter((w) => w.state === "stuck"), waiting = writes.filter((w) => w.state === "waiting"), refused = writes.filter((w) => w.state === "refused");
  const wantAims = madeAnyway.some((m) => m.role !== "student");
  const { aims, kept: onLinks } = wantAims || refused.length > 0 ? await readForReconciliation(writes, { aims: wantAims })
    : { aims: null, kept: new Map<string, KeptPlace>() };
  // The customers with a family page (the roster's families, or members in flat books), each by its family record, found
  // through the family kind of link in one lookup for the list: a customer with none links nowhere.
  const withPage = !roster.roster ? [] : roster.roster.kind === "flat" ? roster.roster.members.map((m) => m.qboId) : roster.roster.families.map((f) => f.customer.qboId);
  const pageOf = (await linksOfCustomers({ families: withPage, students: [] })).familyOfCustomer;
  return (
    <main className="wrap single"><BulkResults>
      <PageAnswer head={<PageHeader title="Reconciliation" lede="Where the portal and QuickBooks don't agree yet, and what needs someone to look at it." />}>

      <section className="box" aria-labelledby="writes-h"><h2 id="writes-h">Changes waiting to reach QuickBooks</h2>
        {writes.length === 0 ? <Notice tone="done" live="none">Nothing is waiting: every change staff and parents made has reached QuickBooks.</Notice> : (
          <>
            <ul>
              <li>Kept in the portal: saved here but not in QuickBooks. Send it again, or give it up and leave QuickBooks as it is.</li>
              <li>Stuck: waits for you. Try again, or give it up and make the change in QuickBooks.</li>
              <li>Waiting: the worker tries again by itself, at longer and longer gaps.</li>
            </ul>
            <p className="hint">Before trying again, the worker reads a fresh copy of the roster, so nothing is made twice or overwritten. A phone, mailing address or sign-in email is never sent over details QuickBooks has that the portal didn&apos;t know of: it is kept here instead.</p>
            {refused.length > 0 && <><h3 className="table-head">Not in QuickBooks, kept in the portal ({refused.length})</h3><Refused items={refused} canChange={canChange} compared={compared} mayCompare={mayCompare} onLinks={onLinks} linking={linking} /></>}
            {stuck.length > 0 && <><h3 className="table-head">Stuck ({stuck.length})</h3><Writes items={stuck} caption="Stuck changes" canChange={canChange} mayLink={linking} mayBill={mayBill} /></>}
            {waiting.length > 0 && <><h3 className="table-head">Waiting ({waiting.length})</h3><Writes items={waiting} caption="Changes waiting" canChange={canChange} mayLink={linking} mayBill={mayBill} /></>}
          </>
        )}
      </section>

      {madeAnyway.length > 0 && <MadeAfterGivingUp items={madeAnyway} linking={linking} canChange={canChange} rosterTag={rosterTag} aims={aims} />}

      <BuyoutsToLook showAmounts={money} canChange={canChange} />

      <EarlierCompanyBuyouts showAmounts={money} canChange={canChange} />

      {noFamily !== null && noFamily.state === "listed" && noFamily.customers.length > 0 && (
        <Notice tone="info" live="none">{NO_FAMILY_WORDS.elsewhere(noFamily.customers.length)} <LinkButton variant="outlined" size="sm" href="/staff/links#no-family-h">Customers with no family, on Accounting links</LinkButton></Notice>
      )}

      <section className="box" aria-labelledby="attention-h"><h2 id="attention-h">Needs attention in the roster{roster.attention.length ? ` (${roster.attention.length})` : ""}</h2>
        {!roster.roster ? <Notice tone="warning" live="none">The roster can&apos;t be shown right now. <Link href="/staff/roster">Open the roster</Link> to see why.</Notice>
          : roster.attention.length === 0 ? <Notice tone="done" live="none">Nothing: the roster is tidy.</Notice> : (
            <DataTable caption="What to tidy, for each customer" captionHidden rowKey={(a) => a.key} rows={roster.attention.map((a, i) => ({ ...a, key: `${a.rule}-${a.qboId ?? a.name}-${i}` }))}
              columns={[
                { key: "name", header: "Customer", rowHeader: true, cell: (a) => { const at = a.qboId === null ? undefined : pageOf.get(a.qboId); return at ? <Link href={familyPage(at)}>{a.name}</Link> : a.name; } },
                { key: "detail", header: "What to tidy", cell: (a) => a.detail },
              ]} />
          )}
      </section>

      {balances && (
        <section className="box" aria-labelledby="look-h"><h2 id="look-h">Money worth a look</h2>
          {balances.worthALook.length === 0 ? <Notice tone="done" live="none">Nothing: every family&apos;s balance in QuickBooks is what its open invoices add up to, as last checked.</Notice> : (
            <>
              <p>QuickBooks&apos; balance for these customers doesn&apos;t match their open invoices. It may be a credit, an unapplied payment, or a charge that isn&apos;t an invoice. Parents see the invoices.</p>
              <WorthALook rows={balances.worthALook} />
            </>
          )}
        </section>
      )}
      </PageAnswer>
    </BulkResults></main>
  );
}
