"use client";
import { useSyncExternalStore } from "react";
import { installDevice, installHintView, type InstallDevice } from "./install-platform";
import { IosInstallSteps } from "./ios-install-steps";
import { installOffer, installedThisVisit, openInstallPrompt, subscribeInstallOffer, watchInstallOffer } from "./install-offer";

watchInstallOffer();

/** Remembered on this device only, like the display choices. */
const DISMISSED_KEY = "br-install-hint";
let dismissedThisVisit = false; // for a browser that won't store anything (private browsing)
const dismissedListeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => { dismissedListeners.add(listener); return () => { dismissedListeners.delete(listener); }; };
function readDismissed(): boolean {
  if (dismissedThisVisit) return true;
  try { return localStorage.getItem(DISMISSED_KEY) === "dismissed"; } catch { return false; }
}
function dismiss() {
  dismissedThisVisit = true;
  try { localStorage.setItem(DISMISSED_KEY, "dismissed"); } catch { /* it stays hidden for this visit only */ }
  for (const listener of dismissedListeners) listener();
}

function readDevice(): InstallDevice {
  if (installedThisVisit()) return "installed";
  return installDevice({
    userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints,
    iosStandalone: (navigator as Navigator & { standalone?: boolean }).standalone,
    displayStandalone: window.matchMedia("(display-mode: standalone)").matches,
  });
}

/**
 * How to put the portal on the home screen. Chromium: an Install button, when the browser has offered a prompt.
 * iPhone and iPad: the steps, since Apple gives a page no button for it. Nothing when the portal is already running
 * from the home screen.
 *
 * `permanent` is the box on the Display page: always there, with no "Not now". Without it the hint can be dismissed,
 * and stays dismissed on this device.
 *
 * It takes no props about the club or the person: nothing here is sent from the server.
 */
export function InstallHint({ permanent = false }: { permanent?: boolean }) {
  // The server and the first browser pass draw nothing: only the browser knows what it is.
  const device = useSyncExternalStore(subscribeInstallOffer, readDevice, () => "unknown" as const);
  const offer = useSyncExternalStore(subscribeInstallOffer, installOffer, () => null);
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed, () => false);
  const view = installHintView({ device, offered: offer !== null, dismissed, permanent });
  if (view === "none") return null;

  return (
    <section className="box install-hint" aria-labelledby="install-h">
      <h2 id="install-h">Add the portal to your home screen</h2>
      <p>It opens with one tap, like any other app. There&apos;s nothing to download from a store.</p>
      {view === "install" && (
        <div className="row-actions install-actions">
          <button type="button" className="btn btn-outlined" onClick={() => { void openInstallPrompt(); }}>Install</button>
          {!permanent && <button type="button" className="btn btn-outlined" onClick={dismiss}>Not now</button>}
        </div>
      )}
      {(view === "ios" || view === "ios-in-app") && (
        <>
          <IosInstallSteps device={view} />
          {!permanent && (
            <div className="row-actions install-actions">
              <button type="button" className="btn btn-outlined" onClick={dismiss}>Not now</button>
            </div>
          )}
        </>
      )}
      {view === "menu" && (
        <p className="install-first">Open your browser&apos;s menu and look for <b>Install</b> or <b>Add to Home Screen</b>. On an iPhone or iPad, use Safari.</p>
      )}
    </section>
  );
}
