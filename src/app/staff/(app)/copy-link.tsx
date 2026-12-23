import { CopyField } from "@/app/components/sign-in-settings/copy-field";

/** The club's link for new families, to copy: on Settings, New families and on Requests. */
export function CopyLink({ address }: { address: string }) {
  return <CopyField label="The link" value={address} button="Copy the link" tonal />;
}
