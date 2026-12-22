// Decides whether a release moves the image tag `stable` (.github/workflows/release.yml): only when its version is
// higher than every other full release's, so a fix to an older version never moves clubs on `stable` backwards.
//
//   node scripts/stable-release.mjs v1.0.1 < tags-of-every-full-release
//
// The tags come one a line, the release's own among them or not. Prints `true` or `false`, and says why on the error
// stream, for the workflow's log. Versions compare as Semantic Versioning 2.0.0 orders them (section 11).
import { pathToFileURL } from "node:url";

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** A release tag's version, or null for a tag the release workflow would refuse. */
export function parseVersion(tag) {
  const m = VERSION.exec(tag);
  return m && { numbers: [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isNumber = (part) => /^\d+$/.test(part);

/** Below 0 when a is the lower version, above 0 when it is the higher, 0 when they are the same. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    const by = order(a.numbers[i], b.numbers[i]);
    if (by) return by;
  }
  // 1.0.0-rc.1 comes before 1.0.0.
  if (!a.pre.length || !b.pre.length) return order(b.pre.length, a.pre.length);
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const [x, y] = [a.pre[i], b.pre[i]];
    // Numbers compare as numbers and come before words.
    const by = isNumber(x) && isNumber(y) ? order(BigInt(x), BigInt(y))
      : isNumber(x) !== isNumber(y) ? (isNumber(x) ? -1 : 1)
      : order(x, y);
    if (by) return by;
  }
  return order(a.pre.length, b.pre.length);
}

/** Whether the release tagged `tag` moves stable, given every full release's tag, and why. */
export function stableMoves(tag, fullReleases) {
  const version = parseVersion(tag);
  if (!version) throw new Error(`"${tag}" is not a version like v1.2.3.`);
  // A tag that is no version was never published by the workflow, so stable can't be on it.
  const others = fullReleases.filter((t) => t !== tag && parseVersion(t));
  const highest = others.reduce((top, t) => (top === null || compareVersions(parseVersion(t), parseVersion(top)) > 0 ? t : top), null);
  if (highest === null) return { moves: true, why: `stable moves to ${tag}: there is no other full release.` };
  const by = compareVersions(version, parseVersion(highest));
  if (by > 0) return { moves: true, why: `stable moves to ${tag}: it is higher than ${highest}, the highest of the other full releases.` };
  return { moves: false, why: `stable stays where it is: ${tag} is ${by < 0 ? "lower than" : "the same version as"} ${highest}, another full release.` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { moves, why } = stableMoves(process.argv[2] ?? "", input.split("\n").map((l) => l.trim()).filter(Boolean));
  console.error(why);
  console.log(String(moves));
}
