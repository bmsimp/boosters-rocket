/** The body, read as it arrives and given up as soon as it passes `length`: "over" for more than it said, "short" for fewer. */
export async function readAtMost(req: Request, length: number): Promise<Uint8Array | "over" | "short"> {
  if (!req.body) return length === 0 ? new Uint8Array() : "short";
  const reader = req.body.getReader();
  const out = new Uint8Array(length);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.byteLength > length) { await reader.cancel().catch(() => undefined); return "over"; }
    out.set(value, got);
    got += value.byteLength;
  }
  return got === length ? out : "short";
}
