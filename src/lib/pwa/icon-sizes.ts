/**
 * The app's icons: the only names /icons/<name> answers, each with its size in pixels and how much of its width the
 * mark may take. The 192 and 512 icons are listed in the manifest twice, for "any" and for "maskable": Android crops a
 * maskable icon to a circle or a rounded square and promises only the middle 80%, so the mark keeps to the middle 60%.
 * The favicon is never cropped and is tiny, so its mark runs wider. A logo's corners reach further than letters do, so
 * on an icon that may be cropped the whole logo, corners included, keeps inside that middle circle (logoBox()).
 */
export const ICONS = {
  "icon-192.png": { size: 192, mark: 0.6, cropped: true },
  "icon-512.png": { size: 512, mark: 0.6, cropped: true },
  "apple-touch-icon.png": { size: 180, mark: 0.6, cropped: true },
  "favicon.png": { size: 48, mark: 0.84, cropped: false },
} as const;
