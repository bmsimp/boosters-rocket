import Link from "next/link";

/**
 * The words of the portal's not-found page, true whatever the cause (a mistyped address, a link that is out of date, a
 * check-in code staff have made again, a page for something that has ended), and never saying which. Drawn by the
 * root not-found page and by the parent pages' own (src/app/(parent)/not-found.tsx).
 */
export function NotFoundWords() {
  return (
    <>
      <h1 className="page-title">We can&apos;t find that page</h1>
      <p className="lede">The link may be out of date, or the page may have moved. Everything else is still where you left it.</p>
      <p className="lede">If you scanned a check-in code at a shift, ask the person running the shift: they can check you in.</p>
      <p className="lede"><Link className="link-line" href="/">Back to the home page</Link></p>
    </>
  );
}
