import type { InstallDevice } from "./install-platform";

const ShareIcon = () => (
  <svg className="install-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M12 15V3M8 7l4-4 4 4M5 11v9h14v-9" />
  </svg>
);

/**
 * The steps that put the portal on an iPhone's or iPad's Home Screen, since Apple gives a page no button for it, with
 * the line for when Add to Home Screen isn't in the list. The one copy of these words: the install hint (Display and the sign-in
 * page) and Home's notifications offer both draw them.
 */
export function IosInstallSteps({ device }: { device: Extract<InstallDevice, "ios" | "ios-in-app"> }) {
  return (
    <>
      {device === "ios-in-app" && (
        <p className="install-first">You&apos;re inside another app&apos;s browser, which can&apos;t do this. First open this page in Safari: look for
          a compass icon or a menu with &ldquo;Open in Safari&rdquo; or &ldquo;Open in browser&rdquo;. Then, in Safari:</p>
      )}
      <ol className="steps-list install-steps">
        <li>Tap Share <ShareIcon /> (the square with an arrow pointing up). If you don&apos;t see it, tap the button with three lines or three dots first.</li>
        <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
        <li>If you see <b>Open as Web App</b>, turn it on. Then tap <b>Add</b>.</li>
      </ol>
      {device === "ios" && (
        // Safari can have it left out of the list, and a link opened from some apps looks exactly like Safari to this page and has none.
        <p className="hint install-first">No Add to Home Screen in the list? Tap <b>Edit Actions</b> at the bottom to add it, or if it isn&apos;t there, tap the compass icon to open this page in Safari and try again.</p>
      )}
    </>
  );
}
