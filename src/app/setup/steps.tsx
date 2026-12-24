import { Notice } from "@/app/components/notice";
import { PROVIDER_LABELS, toSummaryView } from "@/app/components/sign-in-settings/labels";
import { ProviderForm } from "@/app/components/sign-in-settings/provider-form";
import type { ProviderKey, ProviderSummary } from "@/lib/auth/providers";
import type { MailSummary } from "@/lib/mail/settings";
import { MailGuide } from "@/app/components/mail-settings/mail-guide";
import {
  saveSetupProviderAction, goToStepAction, saveFirstAdminAction, startCertificateReplacementSetupAction, discardCertificateReplacementSetupAction,
  saveSetupMailAction, sendSetupTestMailAction, saveSetupClubAction, saveSetupBooksAction,
} from "./actions";
import { BooksForm } from "./books-form";
import { ClubForm, type ClubValues } from "@/app/components/club-settings/club-form";
import { MicrosoftAppSteps, GoogleStaffSteps } from "./instructions";
import { SetupStaffSignIn, SetupStaffSignOut } from "./setup-buttons";
import { FirstAdminForm } from "./admin-email-form";
import { FirstAdminStep } from "./first-admin-step";
import { LinkButton, StateWords } from "@/app/components/ui";

type ByKey = Partial<Record<ProviderKey, ProviderSummary>>;
const view = (s?: ProviderSummary) => (s ? toSummaryView(s) : null);
const certificateActions = (key: "staff-microsoft") =>
  ({ replace: startCertificateReplacementSetupAction.bind(null, key), discard: discardCertificateReplacementSetupAction.bind(null, key) });

/** The club's name, short name, color and time zone, asked first on a new installation, by the Club settings' rules. */
export function ClubStep({ initial, timeZones, saved, error }: { initial: ClubValues; timeZones: string[]; saved: boolean; error?: string }) {
  return (
    <>
      <h2 className="page-title">Step 1: Your club</h2>
      <p className="lede">The club&apos;s name and color are on every page, in every email and on the app parents put on their phones. You can change them later under Settings.</p>
      {error === "club_first" && <Notice tone="problem">Give the club its name and color first.</Notice>}
      <section className="box" aria-labelledby="club-h"><h2 id="club-h">Name, color and time zone</h2>
        <ClubForm initial={initial} timeZones={timeZones} save={saveSetupClubAction} submit="Save" />
      </section>
      <form action={goToStepAction.bind(null, "staff")}><button className="btn" disabled={!saved}>Next: staff sign-in</button></form>
    </>
  );
}

const OUTSIDE = [["microsoft", "staff-microsoft", "Microsoft"], ["google", "staff-google", "Google"]] as const;
export type OutsideStep = (typeof OUTSIDE)[number][0];
export const isOutsideStep = (v: unknown): v is OutsideStep => OUTSIDE.some(([k]) => k === v);

/** One provider's app and its values: the steps, the form and the checks, wherever step 2 draws them. */
function ProviderBox({ of, appUrl, byKey }: { of: OutsideStep; appUrl: string; byKey: ByKey }) {
  return of === "microsoft" ? (
    <section className="box" aria-labelledby="ms-h"><h2 id="ms-h">{PROVIDER_LABELS["staff-microsoft"]}</h2>
      <MicrosoftAppSteps appUrl={appUrl} script="New-BoosterRocketStaffApp.ps1" example="./New-BoosterRocketStaffApp.ps1 -TenantId <your tenant ID or domain>" />
      <ProviderForm providerKey="staff-microsoft" summary={view(byKey["staff-microsoft"])} action={saveSetupProviderAction.bind(null, "staff-microsoft")}
        certificateActions={certificateActions("staff-microsoft")} />
    </section>
  ) : (
    <section className="box" aria-labelledby="g-h"><h2 id="g-h">{PROVIDER_LABELS["staff-google"]}</h2>
      <GoogleStaffSteps appUrl={appUrl} />
      <ProviderForm providerKey="staff-google" summary={view(byKey["staff-google"])} action={saveSetupProviderAction.bind(null, "staff-google")} />
    </section>
  );
}

/**
 * Step 2 while portal sign-in is on, or starts on in a new club (the staff sign-in spec, section 6; mock, screen 9):
 * nothing is needed here, and Microsoft and Google are each set up on a page of their own (`only`), with a way back.
 */
export function PortalStaffStep({ n, appUrl, byKey, only }: { n: number; appUrl: string; byKey: ByKey; only: OutsideStep | null }) {
  if (only) {
    return (
      <>
        <h2 className="page-title">Step {n}: Staff sign-in</h2>
        <ProviderBox of={only} appUrl={appUrl} byKey={byKey} />
        <p><LinkButton variant="outlined" plain href="/setup?step=staff">Back to staff sign-in</LinkButton></p>
      </>
    );
  }
  return (
    <>
      <h2 className="page-title">Step {n}: Staff sign-in</h2>
      <p className="lede">How your board and directors will sign in.</p>
      <section className="box" aria-labelledby="portal-h"><h2 id="portal-h">Portal sign-in</h2>
        <p>Each person uses a passkey, or a password and an authenticator app. There&apos;s nothing to set up here.</p>
        <form action={goToStepAction.bind(null, "mail")} className="box-foot"><button className="btn">Next: outgoing mail</button></form>
      </section>
      <section className="box" aria-labelledby="outside-h"><h2 id="outside-h">Microsoft or Google</h2>
        <p>Add these if your board already uses them. You can do it later in Settings.</p>
        {OUTSIDE.map(([key, provider, name]) => byKey[provider] && (
          <p key={key}><StateWords state={byKey[provider].readable ? "done" : "todo"} words={byKey[provider].readable ? `${name} is set up.` : `${name} isn't finished yet.`} /></p>
        ))}
        <div className="box-foot">
          {OUTSIDE.map(([key, provider, name]) => (
            <LinkButton key={key} variant="outlined" plain href={`/setup?step=staff&provider=${key}`}>
              {/* A small static SVG served as it is: next/image has nothing to optimize in it. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/integrations/${key}.svg`} alt="" width={20} height={20} />{byKey[provider]?.readable ? `Change ${name}` : `Set up ${name}`}
            </LinkButton>
          ))}
        </div>
      </section>
    </>
  );
}

/** Step 2 of a setup reopened while portal sign-in is off: at least one of Microsoft and Google, as before. */
export function StaffStep({ n, appUrl, byKey, error }: { n: number; appUrl: string; byKey: ByKey; error?: string }) {
  const ready = Boolean(byKey["staff-microsoft"]?.readable || byKey["staff-google"]?.readable);
  return (
    <>
      <h2 className="page-title">Step {n}: Staff sign-in</h2>
      <p className="lede">Board members and directors sign in with Microsoft, Google, or both. Set up at least one.</p>
      {error === "staff_first" && <Notice tone="problem">Save at least one staff sign-in first.</Notice>}
      <ProviderBox of="microsoft" appUrl={appUrl} byKey={byKey} />
      <ProviderBox of="google" appUrl={appUrl} byKey={byKey} />
      <form action={goToStepAction.bind(null, "mail")}><button className="btn" disabled={!ready}>Next: outgoing mail</button></form>
    </>
  );
}

/** Where the mail step goes next: the club's books on a new installation, the first Admin on a reopened one. */
type AfterMail = "books" | "admin";
const AFTER_MAIL: Record<AfterMail, string> = { books: "Next: your books", admin: "Next: first Admin" };

export function MailStep({ n, summary, error, next }: { n: number; summary: MailSummary; error?: string; next: AfterMail }) {
  return (
    <>
      <h2 className="page-title">Step {n}: Outgoing mail</h2>
      <p className="lede">Parents sign in with a password, which they choose from a link the portal emails them, and on a new device the portal emails them a code too, so the portal has to be able to send mail first. Use Microsoft 365 if the club has it; otherwise use your mail provider&apos;s SMTP settings.</p>
      {error === "mail_first" && <Notice tone="problem">Save the mail settings and send a test email before going on.</Notice>}
      <MailGuide summary={summary} save={saveSetupMailAction} test={sendSetupTestMailAction} />
      <div className="stack">
        <form action={goToStepAction.bind(null, next)}><button className="btn" disabled={!summary.working}>{AFTER_MAIL[next]}</button></form>
        <form action={goToStepAction.bind(null, "staff")}><button className="btn btn-outlined">Back to staff sign-in</button></form>
      </div>
    </>
  );
}

const BOOKS_ERRORS: Record<string, string> = {
  books_first: "Choose where the club keeps its books first.",
  books_choice: "That didn't go through. Choose again, then press Next.",
};

/**
 * "Your books" (stage 5's slice P8; mock, screen 1), on a new installation: an accounting system, or none
 * with the payments choice. Choosing only records it; the system is connected after setup, from Settings.
 */
export function BooksStep({ n, offered, books, byHand, error }: { n: number; offered: { value: string; label: string; hint: string }[]; books: string; byHand: boolean; error?: string }) {
  const message = error ? BOOKS_ERRORS[error] : undefined;
  return (
    <>
      <h2 className="page-title">Step {n}: Your books</h2>
      <p className="lede">If the club keeps its books in an accounting system, families can see what they owe and pay from the portal. You can change this later under Settings.</p>
      {message && <Notice tone="problem">{message}</Notice>}
      <section className="box" aria-labelledby="books-h"><h2 id="books-h">Where the club keeps its books</h2>
        <BooksForm offered={offered} books={books} payments={byHand ? "byHand" : "none"} save={saveSetupBooksAction} />
      </section>
      <form action={goToStepAction.bind(null, "mail")}><button className="btn btn-outlined">Back to outgoing mail</button></form>
    </>
  );
}

const ADMIN_ERRORS: Record<string, string> = {
  no_session: "The sign-in didn't complete. Try again.",
  not_matched: "That sign-in worked, but it wasn't the Admin email entered above. Sign out, then sign in with that account.",
  other_email: "You signed in with a different account from the Admin email entered above. Sign out, then sign in with that account.",
  not_admin: "That account is a staff member but not an Admin. Sign in as an Admin.",
};

/** The same on the step a new club has, whose field is "Email" and not "Admin email". */
const FIRST_ADMIN_ERRORS: Record<string, string> = { ...ADMIN_ERRORS,
  not_matched: "That sign-in worked, but it wasn't the email entered above. Sign out, then sign in with that account.",
  other_email: "You signed in with a different account from the email entered above. Sign out, then sign in with that account.",
};

const SIGNIN_FAILED = "The sign-in didn't complete. Check the staff sign-in values in the staff sign-in step, then try again.";

export function AdminStep({ n, adminEmail, adminName, byKey, error, signinFailed, back, first }: {
  n: number; adminEmail: string | null; adminName: string | null; byKey: ByKey; error?: string; signinFailed?: boolean; back: "books" | "mail";
  /** A new club, whose first Admin may set up their sign-in here. */ first: boolean;
}) {
  const message = signinFailed ? SIGNIN_FAILED : error ? (first ? FIRST_ADMIN_ERRORS : ADMIN_ERRORS)[error] : undefined;
  if (first) {
    return <FirstAdminStep n={n} name={adminName ?? ""} email={adminEmail ?? ""} problem={message ?? null} back={back}
      outside={OUTSIDE.filter(([, provider]) => byKey[provider]?.readable).map(([key, , name]) => ({ key, name }))} />;
  }
  return (
    <>
      <h2 className="page-title">Step {n}: First Admin</h2>
      <p className="lede">Enter the name and email of the person who will be Admin, then sign in as them. When that works, setup closes and you&apos;re taken to the staff home.</p>
      <section className="box" aria-labelledby="a-h"><h2 id="a-h">Admin</h2>
        <FirstAdminForm initialName={adminName ?? ""} initialEmail={adminEmail ?? ""} action={saveFirstAdminAction} />
        {adminEmail && <div className="stack">
          {byKey["staff-microsoft"]?.readable && <SetupStaffSignIn provider="microsoft" label="Sign in with Microsoft" />}
          {byKey["staff-google"]?.readable && <SetupStaffSignIn provider="google" label="Sign in with Google" />}
        </div>}
        {message && <><Notice tone="problem">{message}</Notice><SetupStaffSignOut /></>}
      </section>
      <form action={goToStepAction.bind(null, back)}><button className="btn btn-outlined">{back === "books" ? "Back to your books" : "Back to outgoing mail"}</button></form>
    </>
  );
}
