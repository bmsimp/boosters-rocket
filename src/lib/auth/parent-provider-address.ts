import { env } from "@/env";
import type { ParentProviderKey } from "./provider-fields";

/**
 * Where Google or Microsoft sends a parent back to: the address the club registers on its app, and the one Google's
 * check names. The endpoint itself comes with connecting an account (slice 2 of the design of 2026-12-21).
 */
export const parentReturnAddress = (key: ParentProviderKey) =>
  `${env.APP_URL.replace(/\/+$/, "")}/api/auth/parent/portal-account/${key === "parent-google" ? "google" : "microsoft"}`;
