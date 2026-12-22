import { describe, it, expect, vi, beforeAll } from "vitest";
import { checkMicrosoft, checkParentGoogle, checkFor } from "@/lib/auth/provider-checks";
import { parentReturnAddress } from "@/lib/auth/parent-provider-address";
import { generateCertificate } from "@/lib/auth/certificate-crypto";

const T = "0f8fad5b-d9cb-469f-a165-70867728950e";
const C = "11111111-2222-3333-4444-555555555555";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const aad = (code: number) => json(400, { error: "invalid_client", error_codes: [code] });

let key: { privateKeyPem: string; thumbprintS256: string; thumbprintSha1Base64Url: string };
beforeAll(async () => {
  const g = await generateCertificate("t");
  key = { privateKeyPem: g.privateKeyPem, thumbprintS256: g.thumbprintS256, thumbprintSha1Base64Url: Buffer.from(g.thumbprintSha1, "hex").toString("base64url") };
});

describe("checkMicrosoft", () => {
  it("sends the token request to the tenant's endpoint", async () => {
    const f = vi.fn(async () => json(200, { access_token: "t" }));
    expect(await checkMicrosoft({ tenantId: T, clientId: C }, key, f)).toEqual({ ok: true });
    const [url] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://login.microsoftonline.com/${T}/oauth2/v2.0/token`);
  });

  it("sends a client assertion and never a client secret", async () => {
    const f = vi.fn(async () => json(200, { access_token: "t" }));
    expect(await checkMicrosoft({ tenantId: T, clientId: C }, key, f)).toEqual({ ok: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    const body = Object.fromEntries(new URLSearchParams(String(init.body)));
    expect(body).toMatchObject({ grant_type: "client_credentials", client_id: C, scope: "https://graph.microsoft.com/.default",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer" });
    expect(body.client_secret).toBeUndefined();
    expect(JSON.parse(Buffer.from(body.client_assertion!.split(".")[1]!, "base64url").toString()).aud).toBe(url);
  });

  it.each([
    [700027, /doesn't have this certificate on the app yet/],
    [700024, /server's clock looks wrong/],
    [700016, /doesn't know that Application \(client\) ID/],
    [90002, /can't find that tenant/],
  ])("explains AADSTS%s", async (code, msg) => {
    const r = await checkMicrosoft({ tenantId: T, clientId: C }, key, async () => aad(code));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(msg);
  });

  it("names an unknown code", async () => {
    const r = await checkMicrosoft({ tenantId: T, clientId: C }, key, async () => aad(1234));
    expect(!r.ok && r.message).toMatch(/AADSTS1234/);
  });

  it("names the old secret codes as unknown now that there is no secret", async () => {
    const r = await checkMicrosoft({ tenantId: T, clientId: C }, key, async () => aad(7000215));
    expect(!r.ok && r.message).toMatch(/AADSTS7000215/);
  });

  it("doesn't blame the values when Microsoft can't be reached", async () => {
    const r = await checkMicrosoft({ tenantId: T, clientId: C }, key, async () => { throw new TypeError("fetch failed"); });
    expect(!r.ok && r.message).toMatch(/Couldn't reach Microsoft/);
  });

  it("treats a 5xx as unreachable", async () => {
    const r = await checkMicrosoft({ tenantId: T, clientId: C }, key, async () => json(503, {}));
    expect(!r.ok && r.message).toMatch(/Couldn't reach Microsoft/);
  });
});

describe("checkFor", () => {
  it("does no network check for Google", async () => {
    const f = vi.fn();
    expect(await checkFor({ key: "staff-google", config: { clientId: "x.apps.googleusercontent.com" }, secret: "s" }, f)).toEqual({ ok: true });
    expect(f).not.toHaveBeenCalled();
  });

  it("checks Microsoft with the draft's assertion", async () => {
    const f = vi.fn(async () => json(200, { access_token: "t" }));
    expect(await checkFor({ key: "staff-microsoft", config: { tenantId: T, clientId: C }, assertion: key }, f)).toEqual({ ok: true });
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(new URLSearchParams(String(init.body)).get("client_assertion")).toBeTruthy();
  });
});

describe("redirects never carry the assertion", () => {
  const redirectingFetch = () => vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.redirect === "error") throw new TypeError("fetch failed: unexpected redirect");
    return json(200, {});
  });

  it("asks fetch to fail on a redirect for the token request, and reports it as unreachable", async () => {
    const f = redirectingFetch();
    const r = await checkMicrosoft({ tenantId: T, clientId: C }, key, f);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe("error");
    expect(!r.ok && r.message).toMatch(/Couldn't reach Microsoft/);
  });
});

describe("checkParentGoogle", () => {
  const G = { clientId: "x.apps.googleusercontent.com" };
  const google = (status: number, error: string, error_description = "") => vi.fn(async () => json(status, { error, error_description }));

  it("offers Google a made-up code with the app's values and this portal's redirect URI, and takes 'bad code' as a yes", async () => {
    const f = google(400, "invalid_grant", "Malformed auth code.");
    expect(await checkParentGoogle(G, "the-secret", f)).toEqual({ ok: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init.redirect).toBe("error");
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({ grant_type: "authorization_code", code: "portal-check", client_id: G.clientId,
      client_secret: "the-secret", redirect_uri: parentReturnAddress("parent-google") });
  });

  it.each([
    [401, "invalid_client", "The OAuth client was not found.", /doesn't know that client ID/],
    [401, "invalid_client", "Unauthorized", /refused the client secret/],
    [400, "redirect_uri_mismatch", "Bad Request", /doesn't have this portal's redirect URI/],
    [400, "unauthorized_client", "Unauthorized", /refused these values \(unauthorized_client\)/],
    [503, "backend_error", "", /Couldn't reach Google/],
  ])("explains %s %s (%s)", async (status, error, description, words) => {
    const r = await checkParentGoogle(G, "the-secret", google(status, error, description));
    expect(!r.ok && r.message).toMatch(words);
    expect(!r.ok && r.message).toContain("Nothing was saved.");
    expect(JSON.stringify(r)).not.toContain("the-secret");
  });

  it("never takes an answer it doesn't know as a yes, nor repeats what isn't Google's own error code", async () => {
    expect(await checkParentGoogle(G, "s", vi.fn(async () => json(200, {})))).toMatchObject({ ok: false });
    expect(await checkParentGoogle(G, "s", vi.fn(async () => new Response("<html>", { status: 200 })))).toMatchObject({ ok: false });
    const r = await checkParentGoogle(G, "s", google(400, "<b>odd</b>"));
    expect(!r.ok && r.message).toContain("(HTTP 400)");
  });

  it("says so when Google can't be reached", async () => {
    const r = await checkParentGoogle(G, "s", async () => { throw new TypeError("fetch failed"); });
    expect(!r.ok && r.message).toMatch(/Couldn't reach Google/);
  });
});

describe("checkFor, the parents' apps", () => {
  it("asks Google for the parents' app, though the staff one is never asked about", async () => {
    const f = vi.fn(async () => json(400, { error: "invalid_grant" }));
    expect(await checkFor({ key: "parent-google", config: { clientId: "x.apps.googleusercontent.com" }, secret: "s" }, f)).toEqual({ ok: true });
    expect(f).toHaveBeenCalledOnce();
  });

  it("asks Microsoft in the directory the app is registered in, and names no script when the certificate isn't there", async () => {
    const f = vi.fn(async () => aad(700027));
    const r = await checkFor({ key: "parent-microsoft", config: { tenantId: T, clientId: C }, assertion: key }, f);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe(`https://login.microsoftonline.com/${T}/oauth2/v2.0/token`);
    expect(r).toEqual({ ok: false, message: "Microsoft doesn't have this certificate on the app yet. Upload it, wait a minute, and try again." });
  });
});
