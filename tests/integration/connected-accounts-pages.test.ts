import { asParent, asStaff, pageOutcome, renderPage, revalidatedPaths } from "../helpers/signed-in";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { parentAuthAccount, parentConnectedAccount } from "@/lib/db/schema";
import SignInSettings from "@/app/(parent)/family/sign-in/page";
import { disconnectAccountAction } from "@/app/(parent)/family/sign-in/actions";
import ConfirmEmail from "@/app/(parent)/family/email/[token]/page";
import PersonPage from "@/app/staff/(app)/parents/[id]/page";
import { accountOutcomeWords } from "@/lib/parents/signin-settings-copy";
import { resetDb, seedStaff } from "../helpers/db";
import { proveRecently, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { providersOn, switchProviders } from "../helpers/connected-accounts";

/** What the pages show of connected accounts (issue #406): the card, the words a round trip left, and staff's one line. */
let a: SeededParent, b: SeededParent;
beforeEach(async () => { await resetDb(); ({ a, b } = await seedTwoFamilies()); asParent(a.identity); });
const text = (html: string) => html.replaceAll("<!-- -->", "").replaceAll("&#x27;", "'");
const settings = async (searchParams: Record<string, string | string[]> = {}) => text(await renderPage(SignInSettings, { searchParams }));
const mine = (p: SeededParent) => eq(parentConnectedAccount.parentId, p.identity.parentId);

describe("the card on Sign-in settings", () => {
  it("isn't drawn while no provider is on and nothing is connected, which is every release before the switch", async () => {
    await db.delete(parentConnectedAccount).where(mine(a));
    const html = await settings({ google: "connected" });
    for (const words of ["instead of your password.", "Connect Google", "is connected"]) expect(html).not.toContain(words);
  });

  it("shows a connected account's address as a label, and its buttons only once the parent has proved it's them", async () => {
    await providersOn("google", "microsoft");
    let html = await settings();
    expect(html).toContain("quillfeather.outside@example.net"); expect(html).toContain("Not connected"); expect(html).toContain("Google and Microsoft"); expect(html).toContain("Sign in with one of these."); // no password yet
    expect(html).not.toContain("google-sub-");
    for (const button of ["Disconnect Google", "Connect Microsoft"]) expect(html).not.toContain(button);
    await proveRecently(a.identity);
    html = await settings();
    expect(html).toContain("Sign in with one of these instead of your password.");
    for (const button of ["Disconnect Google", "Connect Microsoft"]) expect(html).toContain(button);
    // Turned off, a connection can still be ended, and no new one begun.
    await switchProviders();
    html = await settings();
    expect(html).toContain("Disconnect Google"); expect(html).not.toContain("Connect Microsoft"); expect(html).not.toContain("Not connected");
    expect(html).toContain("The club has turned Google sign-in off for now."); expect(html).not.toContain("instead of your password.");
  });

  it("says to choose a password first, in the buttons' place, to a parent with none", async () => {
    await proveRecently(a.identity);
    await db.delete(parentAuthAccount);
    const html = await settings();
    expect(html).toContain("quillfeather.outside@example.net");
    expect(html).not.toContain("Disconnect Google");
    expect(html.split("Email me a link to choose a password").length - 1).toBe(1);
    expect(html).toContain("To connect or disconnect an account, choose a password first."); expect(html).not.toContain("instead of your password");
  });

  it("says how a round trip ended only while that agrees with what is stored, and nothing for any other value", async () => {
    await providersOn("google", "microsoft");
    const google = accountOutcomeWords("Google"), microsoft = accountOutcomeWords("Microsoft");
    expect(await settings({ google: "connected" })).toContain(google.connected);
    for (const o of ["cancelled", "refused", "again"] as const) {
      expect(await settings({ google: o })).not.toContain(google[o]);
      expect(await settings({ microsoft: o })).toContain(microsoft[o]);
    }
    expect(await settings({ microsoft: "connected" })).not.toContain(microsoft.connected);
    for (const v of ["<b>x</b>", "constructor", "__proto__", ["refused", "refused"]]) expect(await settings({ microsoft: v })).not.toMatch(/<b>x|\[native|connect that Microsoft/);
  });
});

describe("the disconnect action", () => {
  it("called as family A with family B's ids in place of a provider changes nothing, and its own leaves B's", async () => {
    await proveRecently(a.identity);
    const [bens] = await db.select().from(parentConnectedAccount).where(mine(b));
    for (const v of [bens!.id, bens!.accountId, bens!.shownEmail!, b.identity.parentId, b.identity.sessionId, String(b.identity.familyId)]) {
      const r = await disconnectAccountAction(v);
      expect(r.ok).toBe(false);
      for (const m of b.markers) expect(JSON.stringify(r)).not.toContain(m);
    }
    expect(await db.select().from(parentConnectedAccount)).toHaveLength(2);
    expect(await disconnectAccountAction("google")).toEqual({ ok: true, message: "Google is disconnected." });
    expect(await db.select().from(parentConnectedAccount)).toEqual([bens]);
    expect(revalidatedPaths()).toContain("/family/sign-in");
  });
});

describe("a change of sign-in email", () => {
  it("says before its button that the account will be disconnected, to a parent who has one", async () => {
    const page = () => renderPage(ConfirmEmail, { params: { token: a.emailChange!.token } }).then(text);
    expect(await page()).toContain(`You sign in with ${a.identity.email} now. Once you say yes, sign in again with the new address; the club's records update too, and your Google account will be disconnected.`);
    await db.delete(parentConnectedAccount).where(mine(a));
    const html = await page();
    expect(html).toContain("to sign in from now on?"); expect(html).not.toContain("disconnected");
  });
});

describe("a parent's page for staff", () => {
  it("says which kind of account is connected, never its address or id, and what a reset does to it", async () => {
    asStaff(await seedStaff({ email: "admin@example.org", name: "Dana", admin: true }));
    const open = async () => { const o = await pageOutcome(PersonPage, { params: { id: a.identity.parentId } }); return text((o as { html: string }).html); };
    let html = await open();
    expect(html).toContain("Connected account"); expect(html).toContain("the portal remembered for them, and disconnects their Google account. They");
    expect(html).not.toContain("quillfeather.outside"); expect(html).not.toContain("google-sub-");
    await db.delete(parentConnectedAccount).where(mine(a));
    html = await open();
    expect(html).not.toContain("Connected account"); expect(html).not.toContain("disconnects");
  });
});
