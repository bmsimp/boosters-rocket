import { requireStaffPage } from "@/lib/guards";
import { ParentProviderSetup } from "../../parent-provider";

export const metadata = { title: "Set up Google for parents" };
export const dynamic = "force-dynamic";

/** The steps for the club's Google app for parents: make it, enter its values, and remove it. */
export default async function GoogleForParentsSetupPage() {
  await requireStaffPage("Settings.SignIn.ReadWrite");
  return ParentProviderSetup({ of: "parent-google" });
}
