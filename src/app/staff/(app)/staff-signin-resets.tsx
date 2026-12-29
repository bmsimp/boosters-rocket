import Link from "next/link";
import { LocalTime } from "@/app/components/local-time";
import { Notice } from "@/app/components/notice";
import { NO_FILTERS, filtersQuery } from "@/lib/audit/query";
import { recentStaffResets } from "@/lib/staff/signin/admin-reset";
import { LinkButton } from "@/app/components/ui";

/**
 * Shown on the staff home, for 7 days, to everyone who may manage staff but the one who did it: a staff member's sign-in
 * reset by an Admin, or an Admin let back in from setup (the staff sign-in spec, section 5), so a reset nobody expected
 * is seen by another Admin. Who, whose and when, never the reason, which the audit log holds and each line links to.
 */
export async function StaffSigninResets({ viewerStaffId }: { viewerStaffId: string }) {
  const { resets, more } = await recentStaffResets(viewerStaffId);
  if (resets.length === 0) return null;
  const log = (action: string, record?: { type: string; id: string }) => `/staff/settings/audit${filtersQuery({ ...NO_FILTERS, action, ...(record ? { record } : {}) })}`;
  return (
    <Notice tone="info" title="Staff sign-ins reset this week" titleId="staff-resets-h">
      <ul className="notice-list">{resets.map((r) => {
        const whose = r.name ?? "someone no longer on staff";
        return (
          <li key={r.auditId}>
            {r.kind === "back_in" ? <>{whose} was given a new way in from the setup page <LocalTime iso={r.at} />.</> : <>{r.by ?? "Someone"} reset {whose}&apos;s sign-in <LocalTime iso={r.at} />.</>}
            {" "}<LinkButton variant="outlined" size="sm" href={log(r.kind === "back_in" ? "staff.signin.back_in" : "staff.signin.reset", { type: "staff_user", id: r.staffUserId })}>In the audit log<span className="visually-hidden">: {whose}</span></LinkButton>
          </li>
        );
      })}</ul>
      {more && <p>These are the latest {resets.length}. There were more this week: <Link href={log("staff.signin.reset")}>every reset is in the audit log</Link>.</p>}
      <p>Didn&apos;t expect one? Ask the other Admins. The reason for a reset is in the audit log.</p>
    </Notice>
  );
}
