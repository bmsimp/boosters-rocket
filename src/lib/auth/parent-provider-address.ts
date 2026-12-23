import { env } from "@/env";
import type { ParentProviderKey } from "./provider-fields";

/**
 * Where Google or Microsoft sends a parent back to: the address the club registers on its app, and the one Google's
 * check names. The parent code plugin answers it (accountReturn(), parent-code-plugin.ts).
 */
export const parentReturnAddress = (key: ParentProviderKey) =>
  `${env.APP_URL.replace(/\/+$/, "")}/api/auth/parent/portal-account/${key === "parent-google" ? "google" : "microsoft"}`;
