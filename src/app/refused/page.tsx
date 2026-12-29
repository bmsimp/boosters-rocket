import { PoweredBy } from "@/app/components/powered-by";
import { BackButton } from "@/app/components/ui";

export const metadata = { title: "Can't sign you in" };

export default function Refused() {
  return (
    <>
      <main className="wrap signin">
        <BackButton plain href="/sign-in" label="Back to sign in" />
        <h1 className="page-title">We can&apos;t sign you in with that account</h1>
        <p className="lede">If you think you should have access, contact your booster club and ask them to check the email they have for you.</p>
      </main>
      <footer className="signin-foot"><PoweredBy /></footer>
    </>
  );
}
