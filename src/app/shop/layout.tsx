import type { Metadata } from "next";
import { ClubBar } from "@/app/components/club-bar";
import { PoweredBy } from "@/app/components/powered-by";
import { getClubSettings } from "@/lib/settings/club";

/** The club shares the shop's address itself: search engines are asked not to list it. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * What surrounds the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md): the club's bar and the badge,
 * the same for everyone. It reads no session, so a signed-in parent sees what a stranger does.
 */
export default async function ShopLayout({ children }: { children: React.ReactNode }) {
  const club = await getClubSettings();
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      {children}
      <footer className="wrap"><PoweredBy /></footer>
    </>
  );
}
