import { requireStaffPage } from "@/lib/guards";
import { ParentProviderSetup } from "../../parent-provider";

export const metadata = { title: "Set up Microsoft for parents" };
export const dynamic = "force-dynamic";

/** The steps for the club's Microsoft app for parents: make it, enter its values, and remove it. */
export default async function MicrosoftForParentsSetupPage() {
  await requireStaffPage("Settings.SignIn.ReadWrite");
  return ParentProviderSetup({ of: "parent-microsoft" });
}
