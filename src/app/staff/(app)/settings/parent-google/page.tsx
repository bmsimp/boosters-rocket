import { requireStaffPage } from "@/lib/guards";
import { ParentProviderView } from "../parent-provider";

export const metadata = { title: "Google for parents" };
export const dynamic = "force-dynamic";

/** The club's Google app for parents: what is set, and the way to its steps. No secret is sent to it. */
export default async function GoogleForParentsPage() {
  await requireStaffPage("Settings.SignIn.ReadWrite");
  return ParentProviderView({ of: "parent-google" });
}
