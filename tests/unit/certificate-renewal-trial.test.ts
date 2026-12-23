import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { X509Certificate, createPublicKey } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeJwt, decodeProtectedHeader, jwtVerify } from "jose";
import * as x509 from "@peculiar/x509";
import { certificateDer, generateCertificate, thumbprintsOf } from "@/lib/auth/certificate-crypto";
import { signEntraAssertion } from "@/lib/auth/client-assertion";

/**
 * scripts/trials/Test-CertificateRenewal.ps1 is run once by the owner against a test tenant (issue #403). Nothing here
 * reaches one: dot-sourced, the script only defines its functions, and these tests put stand-ins in the place of its
 * sign-in, its one request function, its clock and its waits.
 */
vi.setConfig({ testTimeout: 60_000 }); // each test starts a PowerShell or two
const SCRIPT = path.resolve("scripts/trials/Test-CertificateRenewal.ps1");
const source = readFileSync(SCRIPT, "utf8");
const TENANT = "11111111-2222-4333-8444-555555555555";
const APP = "Renewal trial";
const OBJECT_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const CLIENT_ID = "aaaaaaaa-0000-4000-8000-000000000002";
const ENTERPRISE_ID = "aaaaaaaa-0000-4000-8000-000000000003";
const PROOF_AUDIENCE = "00000002-0000-0000-c000-000000000000";
const TOKEN_URL = `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`;

const dir = mkdtempSync(path.join(tmpdir(), "br-renewal-trial-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0; // the tests run at once, so every file has a name of its own

/** Never throws: a test reads the status, so one that fails says what PowerShell said. */
function pwsh(file: string) {
  return new Promise<{ status: number | string; out: string; err: string }>((done) => {
    execFile("pwsh", ["-NoProfile", "-NonInteractive", "-File", file], { encoding: "utf8", timeout: 60_000 }, (error, stdout, stderr) =>
      done({ status: error ? (error.code ?? "stopped") : 0, out: stdout.replace(/\r\n/g, "\n"), err: stderr || (error?.message ?? "") }));
  });
}
/** Runs PowerShell after the script's functions are defined. */
function withFunctions(body: string) {
  const file = path.join(dir, `run-${files++}.ps1`);
  writeFileSync(file, `. '${SCRIPT.replaceAll("'", "''")}' -TenantId '${TENANT}' -AppName '${APP}'\n${body}\n`);
  return pwsh(file);
}
const publicKey = (base64: string) => new X509Certificate(Buffer.from(base64, "base64")).publicKey;

describe.concurrent("the script's proof, certificate and token request", () => {
  const made = withFunctions(`
$now = [datetime]::new(2027, 1, 2, 3, 4, 5, [DateTimeKind]::Utc)
$c = New-TrialCertificate $now.AddDays(180) $now
@{ cert = $c.Base64; proof = New-KeyProof $c '${OBJECT_ID}' $now; assertion = New-ClientAssertion $c '${CLIENT_ID}' $now } | ConvertTo-Json`);
  const now = new Date("2027-01-02T03:04:05Z");
  const read = async () => {
    const { status, out, err } = await made;
    expect(status, err).toBe(0);
    return JSON.parse(out) as { cert: string; proof: string; assertion: string };
  };

  it("signs a proof Microsoft can check: signature, header, aud, iss and 10 minutes", async () => {
    const { cert, proof } = await read();
    const { payload, protectedHeader } = await jwtVerify(proof, publicKey(cert), {
      algorithms: ["RS256"], audience: PROOF_AUDIENCE, issuer: OBJECT_ID, currentDate: now,
    });
    const { thumbprintSha1 } = thumbprintsOf(Buffer.from(cert, "base64"));
    expect(protectedHeader).toEqual({
      alg: "RS256", typ: "JWT", kid: thumbprintSha1, x5t: Buffer.from(thumbprintSha1, "hex").toString("base64url"),
    });
    const nbf = now.getTime() / 1000;
    expect(payload).toEqual({ aud: PROOF_AUDIENCE, iss: OBJECT_ID, nbf, exp: nbf + 600 });
    expect(proof).not.toContain("=");
  });

  it("makes its token request's assertion as signEntraAssertion() does", async () => {
    const { cert, assertion } = await read();
    const pem = await generateCertificate("x");
    const { thumbprintS256, thumbprintSha1 } = thumbprintsOf(Buffer.from(cert, "base64"));
    const portal = await signEntraAssertion({
      privateKeyPem: pem.privateKeyPem, thumbprintS256, thumbprintSha1Base64Url: Buffer.from(thumbprintSha1, "hex").toString("base64url"),
      clientId: CLIENT_ID, tokenEndpoint: TOKEN_URL, now: now.getTime(),
    });
    await jwtVerify(assertion, publicKey(cert), { algorithms: ["PS256"], currentDate: now });
    expect(decodeProtectedHeader(assertion)).toEqual(decodeProtectedHeader(portal));
    expect({ ...decodeJwt(assertion), jti: "" }).toEqual({ ...decodeJwt(portal), jti: "" });
    expect(decodeJwt(assertion).jti).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("makes a certificate like the portal's own, lasting 180 days", async () => {
    const { cert } = await read();
    const mine = new x509.X509Certificate(Uint8Array.from(Buffer.from(cert, "base64")));
    const portal = new x509.X509Certificate(Uint8Array.from(certificateDer((await generateCertificate("Booster Rocket staff (portal.example.org)", now)).certificatePem)));
    expect(mine.subject).toBe(portal.subject);
    expect(mine.issuer).toBe(portal.issuer);
    expect(mine.signatureAlgorithm).toEqual(portal.signatureAlgorithm);
    expect(mine.publicKey.algorithm).toEqual(portal.publicKey.algorithm);
    const extensions = (c: x509.X509Certificate) => c.extensions.map((e) => [e.type, e.critical, Buffer.from(e.value).toString("hex")]);
    expect(extensions(mine)).toEqual(extensions(portal));
    expect(mine.serialNumber).toMatch(/^01[0-9a-f]{30}$/i);
    expect(mine.notBefore).toEqual(portal.notBefore);
    expect(mine.notAfter).toEqual(new Date(now.getTime() + 180 * 86_400_000));
    expect(createPublicKey(publicKey(cert).export({ type: "spki", format: "pem" })).asymmetricKeyDetails?.modulusLength).toBe(2048);
  });
});

describe.concurrent("the results block", () => {
  it("takes out ids, names and addresses, and keeps the code and the reason", async () => {
    const said = {
      long: "A configuration issue is preventing authentication. [Reason - The key was not found., Thumbprint of key used by client: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', Please visit 'https://developer.microsoft.com/graph' and query for 'https://graph.microsoft.com/beta/applications/x']. Trace ID: 99999999-0000-4000-8000-000000000009 Timestamp: 2027-01-02 03:04:05Z",
      names: `AADSTS700016: Application with identifier '${CLIENT_ID}' was not found in the directory 'Lincoln Parents' Club'. Ask pat@lincoln.example or see portal.lincoln.co.uk at 203.0.113.7`,
      dates: "Key credential end date is invalid: 'endDateTime' exceeds the \"Lincoln\" policy of Renewal trial.",
      token: "Bad eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJ4In0.c2lnbmF0dXJl here, hash q83vASNFZ4mrze8BI0VniavN7wE=",
    };
    const r = await withFunctions(`
Add-PrivateValue '${APP}'
$said = @'
${JSON.stringify(said)}
'@ | ConvertFrom-Json
foreach ($p in $said.PSObject.Properties) {
  $body = @{ error = @{ code = 'Authentication_MissingOrMalformed'; message = $p.Value } } | ConvertTo-Json
  Add-Result 1 'No.' (Format-Answer $p.Name (ConvertTo-Answer @{ Status = 401; Body = $body })) 6>$null
  Get-ResultsBlock ''
}`);
    expect(r.status, r.err).toBe(0);
    expect(r.out).not.toMatch(/Lincoln|Club'|Renewal trial|ABCDEF|https?:|@|203\.0|eyJ|c2ln|q83v|[0-9a-f]{8}-[0-9a-f]{4}|Trace ID|co\.uk/);
    expect(r.out.match(/HTTP 401, Authentication_MissingOrMalformed/g)).toHaveLength(4);
    expect(r.out).toContain("The key was not found.");
    expect(r.out).toContain("AADSTS700016: Application with identifier [removed] was not found in the directory [removed]");
    expect(r.out).toContain("'endDateTime' exceeds the [removed] policy of [removed].");
  });
});

/**
 * A Microsoft that answers as $rules says. Its clock moves only when the script waits. What it is sent goes to a file,
 * never to the output, so a test can look for it there.
 */
async function trial(rules: string, end = "") {
  const log = path.join(dir, `log-${files}.json`);
  const r = await withFunctions(`
$script:clock = [datetime]::UtcNow
$script:log = @()
$script:keyCount = 0
$script:apps = @()
function Get-Now { $script:clock }
function Start-Sleep([double]$Seconds) { $script:clock = $script:clock.AddSeconds($Seconds) }
function Connect-MgGraph { param($TenantId, $Scopes, $ContextScope, [switch]$NoWelcome) $script:log += @{ call = 'connect'; scope = $ContextScope } }
function Disconnect-MgGraph { $script:log += @{ call = 'disconnect' } }
function Get-MgContext { @{ TenantId = '${TENANT}'; Account = 'pat@lincoln.example' } }
function Invoke-MgGraphRequest { param($Method, $Uri, $Body, $ContentType)
  $script:log += @{ call = "$Method $Uri"; body = $Body }
  $special = Get-AdminAnswer $Method $Uri
  if ($special) { return $special }
  if ("$Method $Uri" -like 'GET v1.0/applications?*') { return @{ value = $script:apps } }
  if ("$Method $Uri" -eq 'POST v1.0/applications') { return @{ id = '${OBJECT_ID}'; appId = '${CLIENT_ID}' } }
  if ("$Method $Uri" -eq 'POST v1.0/servicePrincipals') { return @{ id = '${ENTERPRISE_ID}' } }
  if ("$Method $Uri" -like 'GET v1.0/servicePrincipals*') { return @{ value = @(@{ id = 'graph-sp' }) } }
}
function Send-Request($Url, $Body, $ContentType, $Token) {
  $script:log += @{ call = $Url; body = $Body; at = $script:clock.ToString('o') }
  if ($Url -like '*/oauth2/v2.0/token') { return Get-TokenAnswer }
  $sent = $Body | ConvertFrom-Json
  return Get-KeyAnswer $Url $sent
}
function Refuse($Status, $Code, $Message) { @{ Status = $Status; Body = (@{ error = @{ code = $Code; message = $Message } } | ConvertTo-Json) } }
function Get-AdminAnswer { }
function Get-TokenAnswer { @{ Status = 200; Body = '{"access_token":"the-access-token"}' } }
function Get-KeyAnswer($Url, $Sent) {
  if ($Url -like '*/removeKey') { return @{ Status = 204; Body = '' } }
  return @{ Status = 200; Body = '{"keyId":"bbbbbbbb-0000-4000-8000-000000000001"}' }
}
${rules}
$ok = Invoke-Trial
Write-Host "ended well: $ok"
${end}
ConvertTo-Json @($script:log) -Depth 4 | Set-Content -LiteralPath '${log.replaceAll("'", "''")}'`);
  expect(r.status, r.err).toBe(0);
  const calls = JSON.parse(readFileSync(log, "utf8")) as { call: string; body?: string; scope?: string; at?: string }[];
  const [, block = ""] = r.out.split("----- Copy from here -----");
  return { out: r.out, block: block.split("----- to here -----")[0]!, calls, names: calls.map((c) => c.call) };
}
const DELETE = `DELETE v1.0/applications/${OBJECT_ID}`;

describe.concurrent("the one request function", () => {
  it("sends the body and the token, never follows a redirect, and reads no answer as status 0", async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => { body += d; });
      req.on("end", () => {
        seen.push(`${req.method} ${req.url} ${req.headers["content-type"]} ${req.headers.authorization} ${body}`);
        if (req.url === "/moved") res.writeHead(302, { location: "/elsewhere" }).end();
        else res.writeHead(400, { "content-type": "application/json" }).end('{"error":{"code":"Bad","message":"Why"}}');
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const file = path.join(dir, "send.ps1");
      writeFileSync(file, `. '${SCRIPT.replaceAll("'", "''")}' -TenantId '${TENANT}' -AppName '${APP}'
$a = Send-Request '${at}/refused' '{"a":1}' 'application/json' 'tok'
$b = Send-Request '${at}/moved' '{}' 'application/json' 'tok'
$c = Send-Request 'http://127.0.0.1:1/' '{}' 'application/json' 'tok'
Write-Host (Format-Answer 'x' (ConvertTo-Answer $a))
Write-Host $b.Status $c.Status`);
      const { out } = await pwsh(file);
      expect(out.trim().split("\n")).toEqual(["x: HTTP 400, Bad, Why", "302 0"]);
      expect(seen).toEqual([
        'POST /refused application/json; charset=utf-8 Bearer tok {"a":1}',
        "POST /moved application/json; charset=utf-8 Bearer tok {}",
      ]);
    } finally {
      server.close();
    }
  });
});

describe.concurrent("a run against a stand-in for Microsoft", () => {
  it("asks the five questions in order, deletes the app, and prints no key, proof, token or id", async () => {
    const t = await trial("");
    expect(t.out).toContain("ended well: True");
    // The results are on the screen before the clean-up, which can fail or wait.
    expect(t.out.indexOf("----- to here -----")).toBeLessThan(t.out.indexOf("Change: deleting the app"));
    expect(t.names[0]).toBe("connect");
    expect(t.calls[0]!.scope).toBe("Process");
    expect(t.names.slice(-2)).toEqual([DELETE, "disconnect"]);
    expect([...t.block.matchAll(/^(\d)\. /gm)].map((m) => m[1])).toEqual(["1", "2", "3", "4", "5"]);
    expect(t.block).toContain("Yes. The answer holds the new key's id.");
    expect(t.block).toContain("730 days was accepted: no limit was met.");
    expect(t.block).toContain("0 seconds after adding. It was not refused again in 60 minutes.");
    expect(t.block).not.toContain("Not answered");

    const app = JSON.parse(t.calls.find((c) => c.call === "POST v1.0/applications")!.body!);
    expect(app.requiredResourceAccess[0].resourceAccess).toHaveLength(5);
    expect(app.requiredResourceAccess[0].resourceAccess.every((a: { type: string }) => a.type === "Scope")).toBe(true);
    // Only the trial's own app is ever changed.
    expect(t.names.filter((n) => /^(POST|PATCH|DELETE) /.test(n))).toEqual([
      "POST v1.0/applications", "POST v1.0/servicePrincipals", "POST v1.0/oauth2PermissionGrants", `PATCH v1.0/applications/${OBJECT_ID}`, DELETE,
    ]);

    const sent = t.calls.filter((c) => c.call.startsWith("https://graph")).map((c) => JSON.parse(c.body!));
    for (const s of sent) {
      expect(t.out).not.toContain(s.proof);
      if (s.keyCredential) expect(t.out).not.toContain(s.keyCredential.key);
    }
    expect(t.out).not.toMatch(/eyJ|the-access-token|PRIVATE KEY/);
    for (const id of [TENANT, OBJECT_ID, CLIENT_ID, ENTERPRISE_ID, APP, "lincoln", "bbbbbbbb"]) expect(t.block).not.toContain(id);

    // Question 5 removes its certificate only once that has expired.
    const remove = t.calls.findIndex((c) => c.call.endsWith("/removeKey"));
    const short = t.calls.slice(0, remove).filter((c) => c.call.endsWith("/addKey")).at(-1)!;
    const ends = new X509Certificate(Buffer.from(JSON.parse(short.body!).keyCredential.key, "base64")).validTo;
    expect(new Date(t.calls[remove]!.at!).getTime()).toBeGreaterThan(new Date(ends).getTime());
    expect(new Date(ends).getTime() - new Date(short.at!).getTime()).toBeLessThanOrEqual(10 * 60_000);
  });

  it("sends each question's wrong or right ids where it says, and the same certificate twice", async () => {
    const t = await trial(`function Get-KeyAnswer($Url, $Sent) {
  if ($Url -like '*/removeKey') { return Refuse 400 'Request_BadRequest' 'No credentials found to be removed.' }
  $script:keyCount++
  if ($script:keyCount -eq 1) { return @{ Status = 200; Body = '{}' } }
  return Refuse 403 'Authorization_RequestDenied' "Insufficient privileges for '${OBJECT_ID}'."
}`);
    const adds = t.calls.filter((c) => c.call.endsWith("/addKey")).map((c) => {
      const body = JSON.parse(c.body!);
      return { url: c.call.replace("https://graph.microsoft.com/v1.0/applications", ""), iss: decodeJwt(body.proof).iss, key: body.keyCredential.key as string };
    });
    const direct = `/${OBJECT_ID}/addKey`, byClient = `(appId='${CLIENT_ID}')/addKey`;
    const madeUp = adds[9]!.iss!;
    expect(adds.map((a) => [a.url, a.iss])).toEqual([
      [direct, OBJECT_ID],
      [direct, CLIENT_ID], [direct, CLIENT_ID], [byClient, OBJECT_ID], [byClient, OBJECT_ID], [byClient, CLIENT_ID], [byClient, CLIENT_ID],
      [`/${ENTERPRISE_ID}/addKey`, ENTERPRISE_ID], [direct, ENTERPRISE_ID], [`/${madeUp}/addKey`, madeUp], [direct, madeUp],
      [direct, OBJECT_ID], [direct, OBJECT_ID], [direct, OBJECT_ID], [direct, OBJECT_ID], [direct, OBJECT_ID],
    ]);
    expect(adds[13]!.key).toBe(adds[0]!.key);
    expect(new Set(adds.map((a) => a.key)).size).toBe(adds.length - 1);
    expect(t.block).toContain("does not hold the new key's id");
    expect(t.block).toContain("No, the Object ID is needed in both.");
    expect(t.block).toContain("A wrong Object ID was refused every time. 730 days was refused. The same one twice was refused.");
    expect(t.block).toContain("HTTP 403, Authorization_RequestDenied, Insufficient privileges for [removed].");
    expect(t.block).not.toContain(madeUp);
  });

  it("keeps trying question 1 for a few minutes, then skips to the clean-up when the answer is no", async () => {
    const t = await trial("function Get-KeyAnswer { Refuse 403 'Authorization_RequestDenied' 'Insufficient privileges.' }");
    expect(t.names.filter((n) => n.endsWith("/addKey")).length).toBeGreaterThan(5);
    expect(t.names.every((n) => !n.includes("appId='") || n.startsWith("GET"))).toBe(true);
    expect(t.block).toContain("No, not in 5 minutes of trying, so the other questions were skipped.");
    expect(t.names.slice(-2)).toEqual([DELETE, "disconnect"]);
  });

  it("times the new certificate, and reports a refusal after the first success", async () => {
    const t = await trial(`$script:asked = 0
function Get-TokenAnswer {
  $ok = @{ Status = 200; Body = '{"access_token":"the-access-token"}' }
  # Only question 4 asks for tokens with nothing between: count from the first poll.
  if (-not $script:polling) { return $ok }
  $script:asked++
  if ($script:asked -le 3 -or $script:asked -eq 6) {
    return @{ Status = 401; Body = (@{ error = 'invalid_client'; error_description = "AADSTS700027: The certificate is not registered. Trace ID: ${TENANT}" } | ConvertTo-Json) }
  }
  if ($script:asked -eq 8) { $script:polling = $false }
  return $ok
}
function Write-Host($Object) { if ("$Object" -like 'Asking for a token*') { $script:polling = $true }; Microsoft.PowerShell.Utility\\Write-Host $Object }`);
    expect(t.block).toContain("30 seconds after adding. It was refused again after that, 1 time.");
    expect(t.block).toContain("refused before the first success: 3");
    expect(t.block).toContain("refused after the first success: 1, the last 50 seconds after adding");
    expect(t.block).toContain("HTTP 401, invalid_client, AADSTS700027: The certificate is not registered.");
  });

  it("doesn't call question 4 answered when Microsoft went quiet", async () => {
    const stops = await trial(`$script:asked = 0
function Get-TokenAnswer {
  if ($script:polling) { $script:asked++; if ($script:asked -ge 2) { if ($script:asked -ge 100) { $script:polling = $false }; return @{ Status = 0; Body = '' } } }
  return @{ Status = 200; Body = '{"access_token":"the-access-token"}' }
}
function Write-Host($Object) { if ("$Object" -like 'Asking for a token*') { $script:polling = $true }; Microsoft.PowerShell.Utility\\Write-Host $Object }`);
    expect(stops.block).toContain("0 seconds after adding. Whether it was refused again is not known");
    const never = await trial(`function Get-TokenAnswer { if ($script:polling) { return @{ Status = 0; Body = '' } }; return @{ Status = 200; Body = '{"access_token":"the-access-token"}' } }
function Write-Host($Object) { if ("$Object" -like 'Asking for a token*') { $script:polling = $true }; Microsoft.PowerShell.Utility\\Write-Host $Object }`);
    expect(never.block).toContain("Not known: it never worked, but Microsoft didn't answer for part of the time.");
  });

  it("tells a certificate refused for its length from an app that can't renew", async () => {
    const t = await trial(`function Get-KeyAnswer($Url, $Sent) {
  $c = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String($Sent.keyCredential.key))
  if (($c.NotAfter - $c.NotBefore).TotalDays -gt 100) { return Refuse 400 'CredentialLifetimeExceeds' 'Too long.' }
  return @{ Status = 200; Body = '{}' }
}`);
    expect(t.block).toContain("Not for 180 days, but the app could add one of 30 days, so the length was refused.");
    expect(t.block).toContain("5. Can removeKey remove an expired certificate?\n   Not answered");
    expect(t.names.slice(-2)).toEqual([DELETE, "disconnect"]);
  });

  it("finds the expired key's id by the administrator's sign-in when addKey's answer holds none", async () => {
    const t = await trial(`function Get-KeyAnswer($Url, $Sent) {
  if ($Url -like '*/removeKey') { $script:removed = $Sent.keyId; return @{ Status = 204; Body = '' } }
  $script:last = $Sent.keyCredential.key
  return @{ Status = 200; Body = '{}' }
}
function Get-AdminAnswer($Method, $Uri) {
  if ($Uri -like '*select=keyCredentials') { return @{ keyCredentials = @(@{ keyId = 'other'; key = 'x' }, @{ keyId = 'cccccccc-0000-4000-8000-000000000001'; key = $script:last }) } }
}`, "Write-Host \"removed: $script:removed\"");
    expect(t.out).toContain("removed: cccccccc-0000-4000-8000-000000000001");
    expect(t.block).toContain("came from the administrator's sign-in");
    expect(t.block).not.toContain("cccccccc");
  });

  it("deletes the app after a failure too, and says how to by hand when it can't", async () => {
    const broke = "if ($Method -eq 'PATCH') { throw 'Refused for ${OBJECT_ID}' }".replace("${OBJECT_ID}", OBJECT_ID);
    const failed = await trial(`function Get-AdminAnswer($Method, $Uri) { ${broke} }`);
    expect(failed.names.slice(-2)).toEqual([DELETE, "disconnect"]);
    expect(failed.block).toContain("The script stopped early: Refused for [removed]");
    expect(failed.out).toContain("ended well: False");

    // The module's own errors: the status in the message, Microsoft's words among headers in ErrorDetails.
    const said = await trial(`function Get-AdminAnswer($Method, $Uri) { if ($Method -eq 'PATCH') {
  $e = [System.Management.Automation.ErrorRecord]::new([Exception]::new('Bad Request'), 'x', 'NotSpecified', $null)
  $e.ErrorDetails = 'HTTP/1.1 400 Bad Request  x-ms-ags-diagnostic: {"ServerInfo":{"Slice":"E"}}  {"error":{"code":"CredentialLifetimeExceeds","message":"Too long for Lincoln Club."}}'
  throw $e } elseif ($Uri -like 'v1.0/organization*') { return @{ value = @(@{ displayName = 'Lincoln Club'; verifiedDomains = @(@{ name = 'lincoln.example' }) }) } } }`);
    expect(said.block).toContain("The script stopped early: Bad Request CredentialLifetimeExceeds: Too long for [removed].");

    const stuck = await trial(`function Get-AdminAnswer($Method, $Uri) { ${broke}; if ($Method -eq 'DELETE') { throw 'no' } }`);
    expect(stuck.out).toContain(`delete it by hand: Entra admin center > App registrations > All applications > '${APP}' > Delete.`);
    expect(stuck.names.at(-1)).toBe("disconnect");
  });

  it("refuses a name in use and another tenant, changing nothing", async () => {
    const used = await trial(`$script:apps = @(@{ id = 'x'; displayName = 'renewal TRIAL' })`);
    const other = await trial("function Get-MgContext { @{ TenantId = 'another'; Account = 'pat@lincoln.example' } }");
    for (const t of [used, other]) {
      expect(t.names.filter((n) => !n.startsWith("GET"))).toEqual(["connect", "disconnect"]);
      expect(t.out).toContain("Nothing was changed.");
      expect(t.out).toContain("ended well: False");
    }
  });
});

describe.concurrent("the script itself", () => {
  it("-DryRun prints the steps and calls nothing", async () => {
    // Every way out is replaced first: a call would print and fail the run.
    const file = path.join(dir, "dry.ps1");
    writeFileSync(file, `
foreach ($n in 'Connect-MgGraph', 'Invoke-MgGraphRequest', 'Get-MgContext', 'Disconnect-MgGraph', 'Invoke-WebRequest', 'Invoke-RestMethod', 'Get-Module') {
  Set-Item "function:global:$n" { throw 'something was called' }
}
& '${SCRIPT.replaceAll("'", "''")}' -TenantId '${TENANT}' -AppName '${APP}' -DryRun
exit $LASTEXITCODE`);
    const r = await pwsh(file);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("Dry run: nothing is called and nothing is changed.");
    for (const n of [1, 2, 3, 4, 5]) expect(r.out).toContain(`Question ${n}:`);
    expect(r.out).toContain("Print the results to paste, delete the app, and sign out.");
    expect(r.out).not.toContain("Change:");
  });

  it("asks for the setup script's permissions, signs in as it does, and keeps nothing on disk", async () => {
    const setup = readFileSync("scripts/setup/New-BoosterRocketStaffApp.ps1", "utf8");
    const scopes = (s: string) => s.match(/\$Scopes = \[ordered\]@\{([\s\S]*?)\n\}/)![1];
    expect(scopes(source)).toBe(scopes(setup));
    expect(source).toContain("'Application.ReadWrite.All', 'DelegatedPermissionGrant.ReadWrite.All' -ContextScope Process -NoWelcome");
    expect(source).not.toMatch(/UseDeviceCode|devicecode|addPassword|secretText|Out-File|Set-Content|Export-|WriteAll|X509Store/i);
    expect(source).toMatch(/finally \{[\s\S]*Remove-TrialApp[\s\S]*Disconnect-MgGraph/);
    expect(source).toContain("AllowAutoRedirect = $false");
  });
});
