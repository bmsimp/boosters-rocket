import { logoHref, type ClubLogo } from "@/lib/pictures/club-logo-rules";

/**
 * The club's tile, 40px high in the club bar: its logo, whole, on white or the club's color as staff chose, or, with
 * none, its short name on its color. Hidden from a screen reader, as the club's name is beside it; `alt` is for the one
 * place it stands alone (the Club page's Logo row). `src` draws a picture not saved yet (the Club page's preview).
 */
export function LogoTile({ shortName, logo, src, alt }: {
  shortName: string; logo: Pick<ClubLogo, "version" | "width" | "height" | "behind"> | null; src?: string; alt?: string;
}) {
  if (!logo) return <span className="monogram" aria-hidden="true">{shortName}</span>;
  return (
    <span className="monogram monogram-logo" data-behind={logo.behind} aria-hidden={alt === undefined ? "true" : undefined}>
      {/* eslint-disable-next-line @next/next/no-img-element -- the portal's own address, already small and kept by its version */}
      <img src={src ?? logoHref(logo)} alt={alt ?? ""} width={logo.width} height={logo.height} />
    </span>
  );
}
