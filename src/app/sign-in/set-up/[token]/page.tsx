import { PASSWORD_COPY } from "@/lib/parents/password-copy";
import { SIGNIN_RETURN_PARAM } from "@/lib/parents/account-providers";
import { accountsInUse } from "@/lib/parents/connected-accounts";
import { linkVerdict } from "@/lib/parents/signin-links";
import { PasswordLinkPage } from "../../password-link-page";

type Props = { params: Promise<{ token: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

// The token is in the address, so it must never be sent on as a referrer. The answer's own header says so
// (`Referrer-Policy: no-referrer`, next.config.ts), so even the head's first requests (styles, scripts, fonts, icons),
// which go before this tag lands (it comes after them in the page), carry no
// address; the tag says the same to anything the page links to.
// The title is the page's own heading.
export async function generateMetadata({ params }: Props) {
  const [verdict, accounts] = await Promise.all([params.then(({ token }) => linkVerdict("setup", token)), accountsInUse()]);
  return { title: verdict.ok && accounts.length > 0 ? PASSWORD_COPY.setupWaysTitle : PASSWORD_COPY.setupTitle, referrer: "no-referrer" as const };
}
// Each open looks the link up again (a link is spent, or runs out, between one open and the next), and is sent no-store.
export const dynamic = "force-dynamic";

/** A set-up link: a person with no password yet chooses one, or uses their Google or Microsoft account. No session; the link is the guard (../../password-link-page.tsx). */
export default async function SetUpPasswordPage({ params, searchParams }: Props) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  return <PasswordLinkPage purpose="setup" token={token} back={query?.[SIGNIN_RETURN_PARAM]} />;
}
