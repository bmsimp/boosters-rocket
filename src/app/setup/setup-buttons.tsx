"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { staffAuthClient } from "@/lib/auth/client";
import { Notice } from "@/app/components/notice";

export const SIGN_IN_NOT_STARTED = "We couldn't start sign-in just then. Please try again in a moment.";

/** Off to Microsoft or Google, to come back to /setup/finish. True when it is on its way; false when it couldn't start. */
export async function leaveToSignIn(provider: "microsoft" | "google"): Promise<boolean> {
  try {
    const r = await staffAuthClient.signIn.social({ provider, callbackURL: "/setup/finish", errorCallbackURL: "/setup?step=admin&signin=failed" });
    return !r?.error;
  } catch { return false; }
}

export function SetupStaffSignIn({ provider, label }: { provider: "microsoft" | "google"; label: string }) {
  const [failed, setFailed] = useState(false);
  const go = async () => {
    setFailed(false);
    if (!(await leaveToSignIn(provider))) setFailed(true);
  };
  return <><button type="button" className="btn" onClick={go}>{label}</button>{failed && <Notice tone="problem">{SIGN_IN_NOT_STARTED}</Notice>}</>;
}

export function SetupStaffSignOut() {
  const router = useRouter();
  return <button type="button" className="btn btn-outlined" onClick={async () => { await staffAuthClient.signOut(); router.push("/setup?step=admin"); router.refresh(); }}>Sign out and try again</button>;
}
