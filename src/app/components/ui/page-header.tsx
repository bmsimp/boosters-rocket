import type { ReactNode } from "react";
import { cx } from "./cx";
import { BackButton } from "./back-button";

/**
 * A page's head: the way back (optional: BackButton), the h1, one quiet line under it, and the page's actions at its end.
 * `sample` draws the title as an h2 in the same look: for a specimen on a page that already has its h1 (the gallery).
 */
export function PageHeader({ title, lede, actions, back, className, sample }: {
  title: ReactNode; lede?: ReactNode; actions?: ReactNode; back?: { href: string; label: string }; className?: string; sample?: boolean;
}) {
  const Title = sample ? "h2" : "h1";
  return (
    <div className={cx("page-head", className)}>
      <div>
        {back && <BackButton href={back.href} label={back.label} />}
        <Title className="page-title">{title}</Title>
        {lede && <p className="lede">{lede}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
