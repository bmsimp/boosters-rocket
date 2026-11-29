import { requireParentPage } from "@/lib/guards";
import { DisplaySettings } from "./display-settings";
import { SignOutButton } from "../../components/sign-out-button";
import { InstallHint } from "../../components/pwa/install-hint";
import { List, ListRow } from "../../components/ui";

export const metadata = { title: "Display" };

export default async function DisplayPage() {
  // The page guards itself, with its own address to come back to after signing in. The layout is not a guard: it does
  // not run again when the browser navigates here from another page.
  await requireParentPage("/display");
  return (
    <main className="wrap single">
      <h1 className="page-title">Display</h1>
      <p className="lede">Make the portal easier to see and read. Changes apply right away.</p>
      {/* On a phone Family has no tab (the bar holds five): it is here, under the initials. From 840px it is in the top links. */}
      <nav className="display-family" aria-label="Your family">
        <List><ListRow href="/family" title="Family" meta="Your students, guardians and contact details" /></List>
      </nav>
      <DisplaySettings />
      <InstallHint permanent />
      <section className="box" aria-labelledby="signout-h">
        <h2 id="signout-h">Signing out</h2>
        <p>On a shared or borrowed device, sign out when you&apos;re done.</p>
        <SignOutButton door="parent" />
      </section>
    </main>
  );
}
