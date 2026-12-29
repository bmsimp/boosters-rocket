import { cx } from "./cx";
import { LinkButton } from "./button";

/**
 * The way back to where a person came from: one quiet text button with a back arrow, above the page's title, the same
 * on every page. PageHeader's `back` draws it; a page whose title is its own h1 draws it itself, first. `plain` loads
 * the whole page again, for a page that must not be shown as it was.
 */
export function BackButton({ href, label, plain, className }: { href: string; label: string; plain?: boolean; className?: string }) {
  return (
    <p className={cx("page-back", className)}>
      <LinkButton variant="text" href={href} {...(plain ? { plain: true as const } : {})}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 12H5M11 6l-6 6 6 6" /></svg>{label}
      </LinkButton>
    </p>
  );
}
