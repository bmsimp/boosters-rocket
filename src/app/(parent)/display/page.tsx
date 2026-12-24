import { requireParentPage } from "@/lib/guards";
import { DisplaySettings } from "./display-settings";
import { SignOutButton } from "../../components/sign-out-button";
import { InstallHint } from "../../components/pwa/install-hint";
import { List, ListRow } from "../../components/ui";
import { myPush } from "@/lib/push/mine";
import { pushPublicKey } from "@/lib/push/keys";
import { ALL_KINDS } from "@/lib/push/rules";
import { NotificationSettings } from "./notification-settings";
import { MessageEmails } from "./message-emails";
import { getsMessageEmails } from "@/lib/parents/message-emails";
import { messagesEmailAllowed } from "@/lib/settings/messages";
import { partsInUse } from "@/lib/settings/parts";

export const metadata = { title: "Display" };

export default async function DisplayPage() {
  // The page guards itself, with its own address to come back to after signing in. The layout is not a guard: it does
  // not run again when the browser navigates here from another page.
  const ctx = await requireParentPage("/display");
  // This session's own notifications (the device is the session), and the portal's public push key for the subscribe.
  // Without a key (the settings key it was sealed with is gone), the card is left out: the page, and Sign out, still work.
  // While volunteering is coming soon (src/lib/settings/parts.ts) there are no shifts to be told about, so that choice is
  // left out, and a device turned on now starts without it: nothing is chosen for a parent that they couldn't see.
  const [push, publicKey, { forms, volunteering }, emailed, allowed] = await Promise.all([myPush(ctx), pushPublicKey().catch(() => null), partsInUse(), getsMessageEmails(ctx.parentId), messagesEmailAllowed()]);
  return (
    <main className="wrap single">
      <h1 className="page-title">Display</h1>
      <p className="lede">Make the portal easier to see and read, and choose what this device tells you.</p>
      {/* On a phone Family has no tab (the bar holds five): it is here, under the initials. From 840px it is in the top links. */}
      <nav className="display-family" aria-label="Your family">
        <List><ListRow href="/family" title="Family" meta="Your students, guardians and contact details" /></List>
      </nav>
      <DisplaySettings />
      {/* Left out while the club emails no messages: there is nothing to turn off. */}
      {allowed && <MessageEmails on={emailed} />}
      {publicKey && <NotificationSettings on={push.on} kinds={push.on ? push.kinds : volunteering ? ALL_KINDS : { ...ALL_KINDS, shifts: false }} publicKey={publicKey} shifts={volunteering} forms={forms} everythingEmailed={emailed} />}
      <InstallHint permanent />
      <section className="box" aria-labelledby="signout-h">
        <h2 id="signout-h">Signing out</h2>
        <p>On a shared or borrowed device, sign out when you&apos;re done.</p>
        <SignOutButton door="parent" />
      </section>
    </main>
  );
}
