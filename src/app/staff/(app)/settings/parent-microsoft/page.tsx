import { requireStaffPage } from "@/lib/guards";
import { ParentProviderView } from "../parent-provider";

export const metadata = { title: "Microsoft for parents" };
export const dynamic = "force-dynamic";

/** The club's Microsoft app for parents: what is set, and the way to its steps. No secret is sent to it. */
export default async function MicrosoftForParentsPage() {
  await requireStaffPage("Settings.SignIn.ReadWrite");
  return ParentProviderView({ of: "parent-microsoft" });
}
