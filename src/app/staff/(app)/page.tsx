import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { seesOneFamily } from "@/lib/messages/staff";
import { MailWarning } from "./mail-warning";
import { seesMailWarning } from "./mail-warning-rule";
import { pluginsOn } from "@/plugins";
import { PluginWarnings } from "./plugin-warnings";
import { SecretExpiryWarning } from "./secret-expiry";
import { SigninResets } from "./signin-resets";
import { StaffSigninResets } from "./staff-signin-resets";
import { TodayBox } from "./today";
import { PageHeader } from "@/app/components/ui";
import { duesHomeLines } from "./dues-home";
import { lentHomeLines } from "./lent-home";
import { storeHomeLines } from "./store-home";
import { healthHomeLines } from "./student-health-home";

/**
 * The staff home: what needs doing today, each item to those who hold its permission, then the warnings about the
 * portal's own connections, and those of the plugins that are on. Counts only, from staff-only queries, but for the line of other Admins' sign-in resets, shown
 * to Admins alone, which names each person reset; like the other lists of many families, not audited. The staff
 * member's own name, display and sign out are on their account page (/staff/account), reached from the bar's initials.
 */
export default async function StaffHome() {
  const ctx = await requireStaffPage();
  const e = ctx.effective;
  // What the plugins that are on add (the `staff.homeLines` slot, stage 5's slice P3): with none on, nothing.
  const slots = (await pluginsOn()).flatMap((p) => (p.slots["staff.homeLines"] ? [p.slots["staff.homeLines"]] : []));
  const [today, warnings, store, lent, dues, health] = await Promise.all([
    Promise.all(slots.map((s) => s.today(e))).then((l) => l.flat()),
    Promise.all(slots.map((s) => s.warnings(e))).then((l) => l.flat()),
    can(e, "Store.Orders.Read") ? storeHomeLines() : Promise.resolve([]),
    can(e, "Lent.Items.Read") ? lentHomeLines() : Promise.resolve([]),
    can(e, "Finance.Dues.Read") ? duesHomeLines() : Promise.resolve([]),
    healthHomeLines(ctx.staffUserId),
  ]);
  return (
    <main className="wrap single staff-home">
      <PageHeader title={<>Hi, {ctx.name.split(/[ @]/)[0]}</>}
        lede={e.isAdmin ? "You're an admin, so you can open every part of the portal. Start by adding the rest of the board under Staff." : "The menu above shows what you can open."} />
      <TodayBox plugin={[...today, ...store, ...lent, ...dues, ...health]} requests={can(e, "Roster.Family.ReadWrite")} forms={can(e, "Forms.Signature.Read")} shifts={can(e, "Volunteer.Event.Read")} events={can(e, "Calendar.Event.Read")}
        messages={can(e, "Messages.Post.ReadWrite") ? { oneFamily: seesOneFamily(e) } : null} />
      {seesMailWarning(e) && <MailWarning canFix={can(e, "Settings.Mail.ReadWrite")} />}
      {can(e, "Settings.SignIn.ReadWrite") && <SecretExpiryWarning />}
      <PluginWarnings warnings={warnings} />
      {/* Every other Admin's sign-in resets of the last 7 days (the sign-in release, slice SI-9a): Admin-only, as the reset is. */}
      {can(e, "Parents.SignInReset.ReadWrite") && <SigninResets viewerStaffId={ctx.staffUserId} />}
      {can(e, "Staff.Users.ReadWrite") && <StaffSigninResets viewerStaffId={ctx.staffUserId} />}
    </main>
  );
}
