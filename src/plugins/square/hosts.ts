// Where Square lives, for the real Square and its sandbox. Its own module, so tests can replace it (vi.mock) with a
// stub server; the app has no other switch.
export type SquareEnvironment = "production" | "sandbox";

export function squareHosts(environment: SquareEnvironment): { api: string; authorize: string } {
  return environment === "sandbox"
    ? { api: "https://connect.squareupsandbox.com", authorize: "https://connect.squareupsandbox.com/oauth2/authorize" }
    : { api: "https://connect.squareup.com", authorize: "https://connect.squareup.com/oauth2/authorize" };
}
