"use client";
import { ConfirmDialog } from "@/app/components/ui";
import { turnOffPortalSigninAction, turnOnPortalSigninAction } from "./actions";

/** The Portal sign-in card's one button (the staff sign-in spec, section 7): off says first whom it signs out. */
export function PortalSwitch({ on, people }: { on: boolean; people: number }) {
  if (!on) {
    return <ConfirmDialog label="Turn on portal sign-in" variant="outlined" act={turnOnPortalSigninAction}
      consequence="You can then add staff who sign in with a passkey or a password. Microsoft and Google keep working." />;
  }
  return <ConfirmDialog label="Turn off portal sign-in" act={turnOffPortalSigninAction}
    consequence={people === 0 ? "Nobody signs in this way yet. Set-up links already emailed will stop working."
      : `${people === 1 ? "1 person signs" : `${people} people sign`} in this way. They'll be signed out, and will need a Microsoft or Google account with the same email.`} />;
}
