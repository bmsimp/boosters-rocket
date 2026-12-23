import { requireParentPage } from "@/lib/guards";
import { EMAIL_COPY, findMyEmailChange } from "@/lib/parents/email-change";
import { ACCOUNT_NAMES } from "@/lib/parents/account-providers";
import { connectedProviders } from "@/lib/parents/connected-accounts";
import { ACCOUNT_COPY, accountsNamed } from "@/lib/parents/signin-settings-copy";
import { ConfirmEmailForm } from "../email-forms";
import { Card, LinkButton, PageHeader } from "../../../../components/ui";

export const metadata = { title: "Your new sign-in email" };
// Each open looks the link up again: a link is spent, or runs out, between one open and the next.
export const dynamic = "force-dynamic";

/**
 * The page the link in the email opens. A parent who must sign in first (with the address they use now) is brought
 * back here. Opening it changes nothing, since mail scanners open links too: it asks, and the button makes the change.
 *
 * The token in the address is untrusted. findMyEmailChange() looks it up among the session's own requests only, made
 * under the session's own family and link; any other token gets the words of a link that has expired, whatever the
 * reason, and nothing of anyone else's request is shown.
 */
export default async function ConfirmEmailPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ctx = await requireParentPage(`/family/email/${token}`);
  const [view, accounts] = await Promise.all([findMyEmailChange(ctx, token), connectedProviders(ctx.parentId)]);
  return (
    <main className="wrap single family-page">
      <PageHeader title="Your sign-in email" />
      {view.state === "ask" ? (
        <Card title={`Use ${view.newEmail} to sign in from now on?`} titleId="confirm-h">
          {accounts.length > 0 ? <p>{ACCOUNT_COPY.emailChange(ctx.email, accountsNamed(accounts.map((a) => ACCOUNT_NAMES[a])))}</p>
            : <p>You sign in with {ctx.email} now. Once you say yes, sign in again with the new address. The club&apos;s records update too.</p>}
          <ConfirmEmailForm token={token} />
        </Card>
      ) : (
        <Card title={view.state === "ask_club" ? "Ask the club" : "This link can't be used"} titleId="confirm-h"
          actions={<LinkButton plain variant="outlined" href="/family">Back to Family</LinkButton>}>
          <p className="help">{view.state === "ask_club" ? EMAIL_COPY.askTheClub : EMAIL_COPY.linkNoGood}</p>
        </Card>
      )}
    </main>
  );
}
