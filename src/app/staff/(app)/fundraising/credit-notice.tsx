import { Notice } from "@/app/components/ui";

/** Why nothing new can be given, or used, on the Fundraising pages; nothing while both can be. */
export function CreditNotice({ on, byHand }: { on: boolean; byHand: boolean }) {
  if (!byHand) return <Notice tone="info" live="none">Fundraising credit works only while payments are tracked by hand. Families keep their balances.</Notice>;
  if (!on) return <Notice tone="info" live="none">Fundraising credit is off, so nothing new can be given. Balances can still be used.</Notice>;
  return null;
}
