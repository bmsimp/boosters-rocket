/** Android may crop a maskable icon to the circle of its middle 80%. A hair inside it, so no rounding touches the edge. */
const SAFE_CIRCLE = 0.79;

/**
 * How much of an icon's width and height the whole logo takes, as shares of the icon: never cropped or stretched, and
 * centered by its caller. On an icon that may be cropped its four corners stay inside the safe circle; on one that
 * never is (the favicon) it fills the mark's square. Pure, and shared with the preview on the Club page.
 */
export function logoBox(logo: { width: number; height: number }, icon: { mark: number; cropped: boolean }): { width: number; height: number } {
  const scale = icon.cropped ? SAFE_CIRCLE / Math.hypot(logo.width, logo.height) : icon.mark / Math.max(logo.width, logo.height);
  return { width: logo.width * scale, height: logo.height * scale };
}
