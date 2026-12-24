import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { listStaff, listRoles } from "@/lib/staff/roles";
import { workingWays } from "@/lib/auth/providers";
import { adminCount } from "@/lib/auth/bootstrap";
import { PageAnswer } from "@/app/components/page-answer";
import { Notice } from "@/app/components/ui";
import { staffSignins } from "@/lib/staff/signin/list";
import { portalSigninOn } from "@/lib/staff/signin/state";
import { InviteForm, PersonRow } from "./people-client";

import { SettingsHeader } from "../back-to-settings";

export const metadata = { title: "Staff" };

export default async function PeoplePage() {
  const ctx = await requireStaffPage("Staff.Users.Read");
  const [people, roles, portal, outside] = await Promise.all([listStaff(), listRoles(), portalSigninOn(), workingWays()]);
  // With portal sign-in off, the page is as it was before there was one.
  const [signins, admins] = portal ? await Promise.all([staffSignins(), adminCount()]) : [null, null];
  const canEdit = can(ctx.effective, "Staff.Users.ReadWrite");
  // What only the reset's dialog says goes only to someone who has one.
  const signinOf = (id: string) => {
    const s = signins?.get(id);
    return s ? { ...s, account: canEdit ? s.account : null, healthReader: canEdit && s.healthReader } : null;
  };
  const options = roles.map((r) => ({ id: r.id, name: r.name, admin: r.key === "admin" }));
  return (
    <main className="wrap single">
      <PageAnswer head={<SettingsHeader effective={ctx.effective} title="Staff" lede="Who signs in as staff, and the roles each holds." />}>
      {canEdit && admins === 1 && <Notice tone="info">Add a second Admin, so one of you can always let the other back in.</Notice>}
      <section className="box" aria-labelledby="staff-h">
        <h2 id="staff-h">People who sign in as staff</h2>
        {canEdit && <p>Tick a person&apos;s roles and select Save roles. What each role lets people do is on the <a href="/staff/settings/roles">Roles</a> page.</p>}
        {!canEdit && <p className="hint">Only an Admin can add someone or change their roles.</p>}
        <ul className="staff-people">{people.map((p) => <PersonRow key={p.id} person={p} roles={options} signin={signinOf(p.id)} canEdit={canEdit} self={p.id === ctx.staffUserId} />)}</ul>
      </section>
      {canEdit && <section className="box" aria-labelledby="invite-h"><h2 id="invite-h">Add someone</h2>
        {!portal && <p>They sign in with their Microsoft or Google account using this email.</p>}
        <InviteForm roles={options} ways={{ portal, outside }} /></section>}
      </PageAnswer>
    </main>
  );
}
