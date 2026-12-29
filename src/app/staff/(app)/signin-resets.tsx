import Link from "next/link";
import { LocalTime } from "@/app/components/local-time";
import { Notice } from "@/app/components/notice";
import { NO_FILTERS, filtersQuery } from "@/lib/audit/query";
import { recentSigninResets } from "@/lib/parents/signin-reset";
import { LinkButton } from "@/app/components/ui";

/**
 * Shown on the staff home to every Admin but the one who did it, for 7 days after an Admin reset a parent's sign-in (the
 * sign-in release, slice SI-9a; open question 22): the reset's only email goes to the address being reset, the very
 * mailbox a caller may hold, so another Admin seeing a reset nobody expected is the second notice. Read from the audit
 * rows; who reset, whose sign-in and when, never the reason, which the audit log holds and the line links to. Showing
 * it writes no audit row, as the rest of the home doesn't.
 */
export async function SigninResets({ viewerStaffId }: { viewerStaffId: string }) {
  const { resets, more } = await recentSigninResets(viewerStaffId);
  if (resets.length === 0) return null;
  const all = `/staff/settings/audit${filtersQuery({ ...NO_FILTERS, action: "parent.signin.reset" })}`;
  return (
    <Notice tone="info" title="Sign-in resets this week" titleId="resets-h">
      <ul className="notice-list">{resets.map((r) => {
        const who = r.by ?? "Someone";
        const audit = `/staff/settings/audit${filtersQuery({ ...NO_FILTERS, action: "parent.signin.reset", record: { type: "parent", id: r.parentId } })}`;
        return (
          <li key={r.auditId}>
            {r.name !== null
              ? <>{who} reset <Link href={`/staff/parents/${r.parentId}`}>{r.name}</Link>&apos;s sign-in <LocalTime iso={r.at.toISOString()} />.</>
              : <>{who} reset the sign-in of a person no longer in the portal <LocalTime iso={r.at.toISOString()} />.</>}
            {" "}<LinkButton variant="outlined" size="sm" href={audit}>In the audit log<span className="visually-hidden">: the reset of {r.name ?? "a person no longer in the portal"}</span></LinkButton>
          </li>
        );
      })}</ul>
      {more && <p>These are the latest {resets.length}. There were more this week: <Link href={all}>every reset is in the audit log</Link>.</p>}
      <p>Didn&apos;t expect one? Ask whoever did it. Their reason is in the audit log.</p>
    </Notice>
  );
}
