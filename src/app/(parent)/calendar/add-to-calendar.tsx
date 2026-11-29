import { ConfirmDialog, Drawer, LinkButton, Notice } from "../../components/ui";
import { makeCalendarLinkAction, removeCalendarLinkAction } from "./actions";
import { CopyLink, PressButton } from "./link-parts";

/** The addresses each calendar service subscribes from: each carries the link to that service, which is what subscribing is. */
export function subscribeAddresses(address: string, clubName: string) {
  const webcal = address.replace(/^https?:\/\//, "webcal://");
  return {
    google: `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`,
    apple: webcal,
    outlook: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(address)}&name=${encodeURIComponent(clubName)}`,
  };
}

const KEEP_IT = "Anyone with this link can see your family's calendar, so keep it to yourselves.";

/**
 * Add to my calendar (the calendar spec, section 4; the mock's screen 4): a Drawer at `?add=calendar` with the
 * guardian's own link for this family (myFeedAddress(), drawn on the server from the session), the three services'
 * buttons, the link to copy, and Make a new link and Turn off this link, each behind a ConfirmDialog. With no link
 * yet, one press makes it. While the club has calendar links off, its button isn't drawn and the Drawer says so.
 * Every prop reaches the browser: only the guardian's own link and words.
 */
export function AddToCalendar({ address, allowed, clubName }: { address: string | null; allowed: boolean; clubName: string }) {
  const body = !allowed
    ? <Notice tone="info">Your club has turned calendar links off for now.</Notice>
    : address === null
      ? (
        <div className="stack">
          <PressButton label="Make my calendar link" busyLabel="Making your link…" act={makeCalendarLinkAction} />
          <Notice tone="info" live="none">{KEEP_IT}</Notice>
        </div>
      )
      : <LinkShown address={address} clubName={clubName} />;
  return (
    <Drawer param="add" value="calendar" label="Add to my calendar" variant="filled" size="lg" trigger={allowed}
      footer={allowed && address !== null ? LINK_PRESSES : undefined}
      title="Add the family's calendar to your phone" description="Your calendar app keeps it up to date by itself, every few hours.">
      {body}
    </Drawer>
  );
}

function LinkShown({ address, clubName }: { address: string; clubName: string }) {
  const to = subscribeAddresses(address, clubName);
  return (
    <div className="stack">
      <div className="stack">
        <LinkButton plain href={to.google} size="lg" target="_blank" rel="noreferrer">Add to Google Calendar</LinkButton>
        <LinkButton plain href={to.apple} size="lg" variant="tonal">Add to Apple Calendar</LinkButton>
        <LinkButton plain href={to.outlook} size="lg" variant="tonal" target="_blank" rel="noreferrer">Add to Outlook</LinkButton>
      </div>
      <CopyLink address={address} />
      <Notice tone="info" live="none">{KEEP_IT}</Notice>
    </div>
  );
}

/** The Drawer's foot while there is a link: a new one, or none. */
const LINK_PRESSES = (
  <>
    <ConfirmDialog label="Make a new link" variant="outlined" cancelLabel="Keep my link" busyLabel="Making your link…"
      consequence="Your old link stops working. Calendars using it stop updating until you add the new one." act={makeCalendarLinkAction} />
    <ConfirmDialog label="Turn off this link" cancelLabel="Keep my link" busyLabel="Turning it off…"
      consequence="Your link stops working. Calendars using it stop updating." act={removeCalendarLinkAction} />
  </>
);
