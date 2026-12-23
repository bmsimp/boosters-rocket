import type { PluginLogo } from "@/plugins/types";
import type { IntegrationRowKey } from "./statuses";

/**
 * Each integration's mark, in a small tile before its name. The vendors' own marks are static files in
 * public/integrations/, as each vendor publishes them, drawn small and never recolored (brand/README.md names their
 * sources; they belong to their owners). Documenso's mark is one ink (`currentColor`, as Documenso draws it), so its
 * file is a mask filled with the page's ink, in light and dark alike. An accounting plugin brings its own mark (its
 * manifest's `offer.logo`). QuickBooks' ball keeps its green and white in both
 * modes and is drawn at Intuit's smallest allowed size, 26px, with half its height clear on every side, so its tile
 * (`logo-roomy`) is larger than the others. SMTP is no vendor: a plain envelope in the page's ink. Boosters Rocket
 * Connect has the kit's own mark (the owner's word of 2026-11-29): its light and dark files, both in the page, the
 * stylesheet showing one, at 32px, the smallest the full-trail mark is drawn, with half its disc's height clear on
 * every side (`logo-connect`). The name beside the tile says what it is, so the tile is hidden from a screen reader.
 */
type Mark = { src: string; size?: undefined } | { text: string } | { mail: true } | { key: true } | { calendar: true } | { light: string; dark: string } | { ink: "documenso" };
const MARKS: Record<IntegrationRowKey, Mark> = {
  documenso: { ink: "documenso" },
  "mail-graph": { src: "/integrations/microsoft.svg" },
  "mail-smtp": { mail: true },
  "staff-microsoft": { src: "/integrations/microsoft.svg" },
  "staff-google": { src: "/integrations/google.svg" },
  "parent-google": { src: "/integrations/google.svg" },
  "parent-microsoft": { src: "/integrations/microsoft.svg" },
  "staff-portal": { key: true },
  // No vendor file of Square's is kept here yet: its name, in the page's ink, until one is added from Square's own kit.
  square: { text: "Sq" },
  // No vendor: a plain calendar in the page's ink.
  "outside-calendars": { calendar: true },
  // The kit's mark, its files unaltered (brand/logos/), one for a light page and one for a dark one.
  connect: { light: "/integrations/boosters-rocket/mark-color.svg", dark: "/integrations/boosters-rocket/mark-color-dark-bg.svg" },
};

export function IntegrationLogo({ of, size = "row" }: { of: IntegrationRowKey | PluginLogo; size?: "row" | "head" }) {
  const m: Mark | PluginLogo = typeof of === "string" ? MARKS[of] : of;
  // A small static SVG served as it is: next/image has nothing to optimize in it.
  // eslint-disable-next-line @next/next/no-img-element
  const img = "src" in m ? <img src={m.src} alt="" width={m.size ?? 20} height={m.size ?? 20} /> : null;
  return (
    <span className={`logo-tile logo-${size}${typeof of !== "string" && of.roomy ? " logo-roomy" : of === "connect" ? " logo-connect" : ""}`} aria-hidden="true">
      {img ??
        ("ink" in m ? <span className={`logo-ink logo-${m.ink}`} />
        : "text" in m ? <span className="logo-text" data-mark={m.text} />
        : "light" in m ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="mark-on-light" src={m.light} alt="" width={32} height={32} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="mark-on-dark" src={m.dark} alt="" width={32} height={32} />
          </>
        )
        : "key" in m ? <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="6.5" cy="10" r="3.5" /><path d="M10 10h7.5M14.5 10v3M17.5 10v2" /></svg>
        : "calendar" in m ? <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4.5" width="14" height="12.5" rx="1.5" /><path d="M3 8.5h14M7 2.75v3.5M13 2.75v3.5" /></svg>
        : <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><rect x="2.5" y="4.5" width="15" height="11" rx="1.5" /><path d="M3 5.5l7 5.5 7-5.5" /></svg>)}
    </span>
  );
}

/**
 * The full QuickBooks logo, for the connect step: Intuit's own files, unchanged, the black one on a light page and the
 * white one on a dark one. Both are in the page and the stylesheet shows one, on the same selectors as the tokens
 * (`data-theme` and the system's preference), which `<picture media>` couldn't see. Drawn 2rem tall with half its
 * ball's height clear on every side (`.qb-full-logo` in booster.css; brand/README.md, "QuickBooks' sizes").
 */
export function QuickBooksFullLogo() {
  return (
    <span className="qb-full-logo">
      {/* Intuit's 2345 x 600 files, served as they are. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="qb-on-light" src="/integrations/quickbooks/qb-logo-black.png" alt="QuickBooks" width={2345} height={600} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="qb-on-dark" src="/integrations/quickbooks/qb-logo-white.png" alt="QuickBooks" width={2345} height={600} />
    </span>
  );
}
