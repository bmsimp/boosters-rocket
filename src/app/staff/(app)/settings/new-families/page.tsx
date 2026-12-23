import { requireStaffPage } from "@/lib/guards";
import { registrationShown } from "@/lib/registration/link-settings";
import type { Missing } from "@/lib/registration/link";
import { LINK_DAYS, LINK_DAYS_MAX } from "@/lib/registration/rules";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { booksNouns } from "@/plugins";
import { CalendarDate, Card, LinkButton, List, ListRow, Notice, StatusBadge } from "@/app/components/ui";
import { PageAnswer } from "@/app/components/page-answer";
import { CopyLink } from "@/app/staff/(app)/copy-link";
import { SettingsHeader } from "../back-to-settings";
import { replaceLinkAction, turnOffRegistrationAction, turnOnRegistrationAction } from "./actions";
import { LinkPresses } from "./link-presses";
import { TurnOnForm } from "./turn-on-form";

export const metadata = { title: "New families" };
export const dynamic = "force-dynamic";

const HREF = { signin: "/staff/settings/parents", welcome: "/staff/settings/parents", mail: "/staff/settings/mail", books: "/staff/settings/integrations" } as const;

/** What stands in the way of an approved family getting in, each with the page that puts it right. */
function MissingRows({ missing, books }: { missing: Missing[]; books: string }) {
  const rows: Record<Missing, { title: string; meta: string; href?: string; link?: string }> = {
    signin: { title: "Parent sign-ins are off", meta: "A new family couldn't sign in.", href: HREF.signin, link: "Open Parent sign-ins" },
    welcome: { title: "Welcome emails are off", meta: "A new family couldn't set up its sign-in.", href: HREF.welcome, link: "Open Parent sign-ins" },
    mail: { title: "Outgoing mail isn't working", meta: "Registration sends links by email.", href: HREF.mail, link: "Open Outgoing mail" },
    books_flat: { title: `${books} has no families`, meta: "Each member there is their own family, so registration isn't offered." },
    books_unset: { title: `${books} isn't set up yet`, meta: "The portal can't tell how families are kept there.", href: HREF.books, link: "Open Integrations" },
  };
  return <List className="list-under">{missing.map((m) => <ListRow key={m} status={{ tone: "due" }} title={rows[m].title} meta={rows[m].meta}
    action={rows[m].href && <LinkButton variant="outlined" size="sm" href={rows[m].href}>{rows[m].link}</LinkButton>} />)}</List>;
}

/**
 * The club's link for new families (docs/superpowers/specs/2026-12-21-family-registration-design.md, section 2): what is
 * missing before it can be turned on, the last day it works, and while it is on, the link, its QR code and the two
 * presses that stop it. Admins only: it opens a page anyone with the link can write to.
 */
export default async function NewFamiliesPage() {
  const ctx = await requireStaffPage("Settings.Parents.ReadWrite");
  const [r, today, nouns] = await Promise.all([registrationShown(), clubToday(), booksNouns()]);
  const missing = r.missing.length > 0 && <MissingRows missing={r.missing} books={nouns.books.charAt(0).toUpperCase() + nouns.books.slice(1)} />;
  return (
    <main className="wrap single">
      <PageAnswer head={<SettingsHeader effective={ctx.effective} title="New families" lede="Share a link so new families can register. Staff check each one before it's added." />}>
        {missing && <Card title={r.on ? "Why the link isn't working" : "Before you turn it on"} titleId="missing-h">{missing}</Card>}
        {!r.on && !missing && (
          <Card title="Registration" titleId="registration-h">
            <p><StatusBadge tone="neutral">Off</StatusBadge></p>
            {r.ended && <p>The last link stopped working after <CalendarDate iso={r.ended} />.</p>}
            <TurnOnForm first={today} day={daysAfter(today, LINK_DAYS)} last={daysAfter(today, LINK_DAYS_MAX)} act={turnOnRegistrationAction} />
          </Card>
        )}
        {r.on && (
          <Card title="Registration" titleId="registration-h">
            <div className="stack stack-wide">
              {r.works && !r.full ? <p><StatusBadge tone="done">On until <CalendarDate iso={r.until} /></StatusBadge></p>
                : <><p><StatusBadge tone="due">{r.works ? "Full" : "Not working"}</StatusBadge></p><p>The link&apos;s last day is <CalendarDate iso={r.until} />.</p></>}
              {r.works && r.full && <p>New families can register again once some waiting ones are answered, or a day has passed.</p>}
              {r.address === null ? <Notice tone="warning" live="none">The portal can&apos;t show this link any more. Make a new one.</Notice> : <CopyLink address={r.address} />}
              <div className="row-actions">
                {r.address !== null && <LinkButton variant="outlined" href="/staff/settings/new-families/code">Print a QR code</LinkButton>}
                <LinkPresses replace={replaceLinkAction} turnOff={turnOffRegistrationAction} />
              </div>
            </div>
          </Card>
        )}
      </PageAnswer>
    </main>
  );
}
