import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { messagesEmailAllowed } from "@/lib/settings/messages";
import { Card, StateWords } from "@/app/components/ui";
import { SettingsHeader } from "../back-to-settings";
import { SwitchButton } from "../parents/forms";
import { setMessagesEmailAction } from "./actions";

export const metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

/**
 * The club's one setting for messages (club messages, spec section 4): whether a message may be emailed to families.
 * Seen with the Club's read; changed by an Admin alone (Settings.Messages.ReadWrite), and shown to anyone else
 * read-only with the line that says who can.
 */
export default async function MessagesSettingsPage() {
  const ctx = await requireStaffPage("Settings.Club.Read");
  const on = await messagesEmailAllowed();
  const canChange = can(ctx.effective, "Settings.Messages.ReadWrite");
  return (
    <main className="wrap single">
      <SettingsHeader effective={ctx.effective} title="Messages" />
      <Card title="Emailing messages to families" titleId="msg-email-h">
        <StateWords state={on ? "done" : "todo"} words={on ? "On: messages can be emailed to families" : "Off: messages are only in the portal"} />
        {on && <p>Each parent is emailed once for a message.</p>}
        <p>{on ? "If you turn this off, email waiting to go is held until it's on again."
          : "While this is off, email already waiting to go to families isn't sent. It goes once emailing is turned back on, to everyone who can still read the message."}</p>
        {canChange
          ? <SwitchButton quiet={on} label={on ? "Stop emailing messages" : "Allow messages to be emailed to families"} pendingLabel="Saving…" act={setMessagesEmailAction.bind(null, !on)} />
          : <p className="hint">Only an Admin can change this.</p>}
      </Card>
    </main>
  );
}
