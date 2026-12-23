#Requires -Version 7.0
<#
.SYNOPSIS
  Tries, on a test Microsoft tenant, whether an app can renew its own sign-in certificate.
.DESCRIPTION
  The trial of section 6 of docs/superpowers/specs/2026-12-22-certificate-renewal-design.md. Use a test tenant, never a
  club's own. You sign in with the normal Microsoft browser sign-in, as an administrator of that tenant. The script then
  makes a throwaway app, asks Microsoft five questions with it, deletes it, and prints results that are safe to post in
  public. It takes about an hour and a half. Every change is announced before it is made, keys stay in memory, and no
  key, proof or token is printed.
.EXAMPLE
  ./Test-CertificateRenewal.ps1 -TenantId 0f8fad5b-d9cb-469f-a165-70867728950e -AppName 'Renewal trial' -DryRun
.EXAMPLE
  ./Test-CertificateRenewal.ps1 -TenantId 0f8fad5b-d9cb-469f-a165-70867728950e -AppName 'Renewal trial'
#>
[CmdletBinding()]
param(
  # The test tenant's Directory (tenant) ID.
  [Parameter(Mandatory)][guid]$TenantId,
  # A name for the throwaway app. It must not be in use in the tenant.
  [Parameter(Mandatory)][ValidateLength(3, 100)][ValidatePattern('\S')][string]$AppName,
  # Print the steps and call nothing.
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
# -Debug and -Verbose make PowerShell's own commands print requests, so they are kept off.
$DebugPreference = 'SilentlyContinue'
$VerbosePreference = 'SilentlyContinue'

$GraphAppId = '00000003-0000-0000-c000-000000000000'
$ProofAudience = '00000002-0000-0000-c000-000000000000'
$GraphUrl = 'https://graph.microsoft.com/v1.0'
$TokenUrl = "https://login.microsoftonline.com/$TenantId/oauth2/v2.0/token"
# The setup script's sign-in permissions (scripts/setup/New-BoosterRocketStaffApp.ps1): Microsoft Graph, delegated.
$Scopes = [ordered]@{
  'openid' = '37f7f235-527c-4136-accd-4a02d197296e'; 'profile' = '14dad69e-099b-42c9-810b-d002981feec1'
  'email' = '64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0'; 'offline_access' = '7427e0e9-2fba-42fe-b0c0-848c9e6a8182'
  'User.Read' = 'e1fe6dd8-ba31-4d61-89e7-88639da4683d'
}
$FirstDays = 30        # The app's first certificate. Short, so a limit set on the tenant for question 3 doesn't refuse it.
$RenewedDays = 180     # The owner's decision, 2026-12-22.
$LongDays = 730        # As long as a certificate made by hand lasts today.
$ExpiringMinutes = 10  # Question 5's certificate.
$ExpiredWaitMinutes = 5 # Past its end, so a small difference between clocks doesn't matter.
$NewAppMinutes = 5     # How long a new app is given before "no" is taken as the answer.
$PollMinutes = 60      # Question 4.

$Questions = @(
  "Can the app add a $RenewedDays-day certificate with its own token?"
  'Does the client ID work in place of the Object ID?'
  "What does Microsoft answer for a wrong Object ID, a $LongDays-day certificate, and the same one twice?"
  'How long until a token request with a new certificate works?'
  'Can removeKey remove an expired certificate?'
)
$State = @{ App = $null; Sp = $null; CreateSent = $false; First = $null; Added = $null; Results = @(); Private = @(); Keys = @() }

# ---- Small helpers -------------------------------------------------------------------------------------------------

function Get-Now { [datetime]::UtcNow }

function ConvertTo-Base64Url([byte[]]$Bytes) { [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_') }

function Write-Change([string]$Text) { Write-Host "Change: $Text" }

function Add-PrivateValue([string[]]$Values) { $State.Private += @($Values | Where-Object { $_ }) }

<# Microsoft's words with ids, names and addresses taken out. It removes too much rather than too little. #>
function Remove-PrivateDetail([string]$Text) {
  if (-not $Text) { return '' }
  $gone = '[removed]'
  # Microsoft ends a sign-in error with trace ids and a time.
  $t = ($Text -replace '(?s)\s*(Trace ID|Correlation ID|Timestamp):.*$', '') -replace '\s+', ' '
  foreach ($value in ($State.Private | Sort-Object Length -Descending)) { $t = $t -replace "(?<![A-Za-z0-9])$([regex]::Escape($value))(?![A-Za-z0-9])", $gone }
  $t = $t -replace '\beyJ[\w-]+(\.[\w-]*)*', $gone
  $t = $t -replace '(?i)\b[a-z][a-z0-9+.-]*://[^\s''"<>]+', $gone
  $t = $t -replace '[^\s@''"<>(]+@[^\s@''"<>)]+', $gone
  $t = $t -replace '(?i)\b[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}\b', $gone
  # Keys, thumbprints and hashes: long runs with a digit in them, so Microsoft's long error codes stay.
  $t = $t -replace '(?<![A-Za-z0-9+/_-])(?=[A-Za-z+/_-]*\d)[A-Za-z0-9+/_-]{27,}={0,2}', $gone
  $t = $t -replace '\b\d{1,3}(\.\d{1,3}){3}\b', $gone
  $t = $t -replace '\b([A-Za-z0-9-]+\.)+[a-z]{2,24}\b', $gone
  # A quoted value can be a tenant's or an app's name. Only the names of the request's own fields are kept.
  $field = '^(keyCredentials?|passwordCredential|endDateTime|startDateTime|customKeyIdentifier|keyId|key|type|usage|proof|aud|iss|nbf|exp|id|appId|client_assertion|client_id|scope)$'
  $keep = { param($m) if ($m.Groups[1].Value -cmatch $field) { $m.Value } else { $gone } }
  $t = [regex]::Replace($t, "(?<![A-Za-z0-9])['\u2018](.*?)['\u2019](?![A-Za-z0-9])", $keep)
  $t = [regex]::Replace($t, '["\u201C](.*?)["\u201D]', $keep)
  # A name with an apostrophe at a word's end closes its quotes early: take the rest of it too.
  $t = $t -replace "\[removed\][^'\[]*'(?![A-Za-z0-9])", $gone
  $t = $t.Trim()
  if ($t.Length -gt 400) { $t = $t.Substring(0, 400) + '...' }
  return $t
}

# ---- Certificates, proofs and token requests -----------------------------------------------------------------------

<# As generateCertificate() in src/lib/auth/certificate-crypto.ts, except how long it lasts. The key stays in memory. #>
function New-TrialCertificate([datetime]$NotAfter, [datetime]$Now = (Get-Now)) {
  $sha256 = [System.Security.Cryptography.HashAlgorithmName]::SHA256
  $pkcs1 = [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
  $rsa = [System.Security.Cryptography.RSA]::Create(2048)
  $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Booster Rocket staff (portal.example.org)', $rsa, $sha256, $pkcs1)
  $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true))
  $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $true))
  [byte[]]$serial = @([byte]1) + [System.Security.Cryptography.RandomNumberGenerator]::GetBytes(15) # the leading 01 keeps it positive
  $signer = [System.Security.Cryptography.X509Certificates.X509SignatureGenerator]::CreateForRSA($rsa, $pkcs1)
  $certificate = $request.Create($request.SubjectName, $signer, [DateTimeOffset]::new($Now.AddMinutes(-5)), [DateTimeOffset]::new($NotAfter), $serial)
  $State.Keys += $rsa
  [byte[]]$der = $certificate.RawData
  return @{
    Rsa = $rsa; Base64 = [Convert]::ToBase64String($der); NotAfter = $NotAfter
    Sha1 = [System.Security.Cryptography.SHA1]::HashData($der); Sha256 = [System.Security.Cryptography.SHA256]::HashData($der)
  }
}

function New-SignedJwt([System.Collections.IDictionary]$Header, [System.Collections.IDictionary]$Claims, $Rsa, $Padding) {
  $parts = @($Header, $Claims) | ForEach-Object { ConvertTo-Base64Url ([Text.Encoding]::UTF8.GetBytes(($_ | ConvertTo-Json -Compress))) }
  $signed = $parts -join '.'
  $signature = $Rsa.SignData([Text.Encoding]::ASCII.GetBytes($signed), [System.Security.Cryptography.HashAlgorithmName]::SHA256, $Padding)
  return "$signed.$(ConvertTo-Base64Url $signature)"
}

<# The proof addKey and removeKey ask for (the spec's section 5), signed and headed as Microsoft's own example does. #>
function New-KeyProof($Certificate, [string]$Issuer, [datetime]$Now = (Get-Now)) {
  $nbf = [DateTimeOffset]::new($Now).ToUnixTimeSeconds()
  $header = [ordered]@{ alg = 'RS256'; typ = 'JWT'; kid = [Convert]::ToHexString($Certificate.Sha1); x5t = ConvertTo-Base64Url $Certificate.Sha1 }
  $claims = [ordered]@{ aud = $ProofAudience; iss = $Issuer; nbf = $nbf; exp = $nbf + 600 }
  return New-SignedJwt $header $claims $Certificate.Rsa ([System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
}

<# As signEntraAssertion() in src/lib/auth/client-assertion.ts. #>
function New-ClientAssertion($Certificate, [string]$ClientId, [datetime]$Now = (Get-Now)) {
  $iat = [DateTimeOffset]::new($Now).ToUnixTimeSeconds()
  $header = [ordered]@{ alg = 'PS256'; typ = 'JWT'; 'x5t#S256' = ConvertTo-Base64Url $Certificate.Sha256; x5t = ConvertTo-Base64Url $Certificate.Sha1 }
  $claims = [ordered]@{ iss = $ClientId; sub = $ClientId; aud = $TokenUrl; jti = [guid]::NewGuid().ToString(); nbf = $iat; iat = $iat; exp = $iat + 300 }
  return New-SignedJwt $header $claims $Certificate.Rsa ([System.Security.Cryptography.RSASignaturePadding]::Pss)
}

# ---- Talking to Microsoft as the app -------------------------------------------------------------------------------

<# One request, never following a redirect: it could carry a token elsewhere. Status 0 is no answer. #>
function Send-Request([string]$Url, [string]$Body, [string]$ContentType, [string]$Token) {
  $handler = [System.Net.Http.HttpClientHandler]::new()
  $handler.AllowAutoRedirect = $false
  $client = [System.Net.Http.HttpClient]::new($handler)
  $client.Timeout = [TimeSpan]::FromSeconds(30)
  try {
    $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, $Url)
    $request.Content = [System.Net.Http.StringContent]::new($Body, [Text.Encoding]::UTF8, $ContentType)
    if ($Token) { $request.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $Token) }
    $response = $client.SendAsync($request).GetAwaiter().GetResult()
    return @{ Status = [int]$response.StatusCode; Body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() }
  } catch {
    return @{ Status = 0; Body = '' }
  } finally {
    $client.Dispose()
  }
}

<# Status, code and message of an answer, with the private parts taken out, and the answer's JSON for the script alone. #>
function ConvertTo-Answer($Response) {
  $json = $null
  try { $json = $Response.Body | ConvertFrom-Json -AsHashtable } catch { $json = $null }
  $code = ''; $message = ''
  if ($Response.Status -eq 0) { $message = 'No answer from Microsoft.' }
  elseif ($Response.Status -ge 300 -and $json -is [System.Collections.IDictionary]) {
    if ($json['error'] -is [System.Collections.IDictionary]) { $code = $json['error']['code']; $message = $json['error']['message'] }
    else { $code = $json['error']; $message = $json['error_description'] }
  }
  return @{ Status = $Response.Status; Ok = $Response.Status -ge 200 -and $Response.Status -lt 300
    Code = Remove-PrivateDetail "$code"; Message = Remove-PrivateDetail "$message"; Json = $json }
}

function Test-Busy($Answer) { $Answer.Status -eq 0 -or $Answer.Status -eq 429 -or $Answer.Status -ge 500 }

function Request-Token($Certificate) {
  $form = [ordered]@{
    grant_type = 'client_credentials'; client_id = $State.App.appId; scope = 'https://graph.microsoft.com/.default'
    client_assertion_type = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
    client_assertion = New-ClientAssertion $Certificate $State.App.appId
  }
  $body = ($form.GetEnumerator() | ForEach-Object { "$($_.Key)=$([uri]::EscapeDataString($_.Value))" }) -join '&'
  return ConvertTo-Answer (Send-Request $TokenUrl $body 'application/x-www-form-urlencoded' '')
}

<# A token of the app's own, from its first certificate. A new app's first tries can be refused. #>
function Get-AppToken {
  $until = (Get-Now).AddMinutes($NewAppMinutes)
  while ($true) {
    $answer = Request-Token $State.First
    if ($answer.Ok -and $answer.Json['access_token']) { return @{ Token = $answer.Json['access_token']; Answer = $answer } }
    if ((Get-Now) -ge $until) { return @{ Token = $null; Answer = $answer } }
    Start-Sleep -Seconds 15
  }
}

function Send-KeyCall([string]$Action, [string]$Address, [string]$Issuer, [System.Collections.IDictionary]$Body) {
  $got = Get-AppToken
  if (-not $got.Token) { $got.Answer.NoToken = $true; return $got.Answer }
  $Body.proof = New-KeyProof $State.First $Issuer
  return ConvertTo-Answer (Send-Request "$GraphUrl/applications$Address/$Action" ($Body | ConvertTo-Json -Depth 5 -Compress) 'application/json' $got.Token)
}

<#
  Adds a certificate as the app. A busy or lost answer is tried again, each time with a new certificate: the last may have
  been added after all, and would then be refused as a second one. -Certificate sends that very one.
#>
function Add-Key([string]$What, [string]$Address, [string]$Issuer, [scriptblock]$NotAfter, $Certificate) {
  for ($try = 1; ; $try++) {
    $sending = if ($Certificate) { $Certificate } else { New-TrialCertificate (& $NotAfter) }
    Write-Change "asking Microsoft, as the app, to add $What."
    $answer = Send-KeyCall 'addKey' $Address $Issuer @{ keyCredential = @{ type = 'AsymmetricX509Cert'; usage = 'Verify'; key = $sending.Base64 }; passwordCredential = $null }
    $answer.Certificate = $sending
    if ($try -ge 3 -or -not (Test-Busy $answer)) { return $answer }
    Start-Sleep -Seconds 15
  }
}

# ---- Results -------------------------------------------------------------------------------------------------------

function Add-Result([int]$Number, [string]$Answer, [string[]]$Details = @()) {
  $State.Results += @{ Number = $Number; Answer = $Answer; Details = $Details }
  Write-Host "Answer $Number`: $Answer"
}

function Format-Answer([string]$What, $Answer) {
  $said = if ($Answer.Status -eq 0) { 'no answer' } else { "HTTP $($Answer.Status)" }
  $line = "$What`: $said"
  if ($Answer.NoToken) { $line += ' (to the token request, so this was never asked)' }
  if ($Answer.Code) { $line += ", $($Answer.Code)" }
  if ($Answer.Message) { $line += ", $($Answer.Message)" }
  return $line
}

function Get-ResultsBlock([string]$Stopped) {
  $lines = @('----- Copy from here -----', 'Certificate renewal trial, section 6 of the design')
  for ($n = 1; $n -le $Questions.Count; $n++) {
    $result = $State.Results | Where-Object { $_.Number -eq $n } | Select-Object -Last 1
    $lines += '', "$n. $($Questions[$n - 1])"
    if ($result) { $lines += "   $($result.Answer)"; $lines += @($result.Details | ForEach-Object { "   - $_" }) }
    else { $lines += '   Not answered: the script ended before this question was finished.' }
  }
  if ($Stopped) { $lines += '', "The script stopped early: $Stopped" }
  return $lines + '----- to here -----'
}

# ---- The administrator's part --------------------------------------------------------------------------------------

<# As the signed-in administrator. A new app isn't known everywhere at once, so its first calls are tried again. #>
function Invoke-Admin([string]$Method, [string]$Path, $Body, [int]$Tries = 1) {
  for ($try = 1; ; $try++) {
    try {
      if ($Body) { return Invoke-MgGraphRequest -Method $Method -Uri "v1.0/$Path" -Body ($Body | ConvertTo-Json -Depth 6) -ContentType 'application/json' }
      return Invoke-MgGraphRequest -Method $Method -Uri "v1.0/$Path"
    } catch {
      if ($try -ge $Tries) { throw }
      Start-Sleep -Seconds 10
    }
  }
}

<# What Microsoft said when an administrator's call failed. The module puts it, among headers, in ErrorDetails. #>
function Get-FailureText($Failure) {
  $text = $Failure.Exception.Message
  if ("$($Failure.ErrorDetails)" -match '(?s)\{\s*"error"\s*:.*\}') {
    try { $said = ($Matches[0] | ConvertFrom-Json -AsHashtable)['error']; $text += " $($said['code']): $($said['message'])" } catch { return $text }
  }
  return $text
}

function Test-NameInUse {
  $uri = 'applications?$select=id,displayName&$top=999'
  while ($uri) {
    $page = Invoke-Admin GET $uri
    if (@($page.value | Where-Object { $_.displayName -eq $AppName }).Count) { return $true }
    $uri = if ($page.'@odata.nextLink') { $page.'@odata.nextLink' -replace '^https://[^/]+/v1\.0/', '' } else { $null }
  }
  return $false
}

function New-TrialApp {
  if (Test-NameInUse) { throw "An app named '$AppName' already exists in this tenant. Run this again with another -AppName. Nothing was changed." }
  $access = @{ resourceAppId = $GraphAppId; resourceAccess = @($Scopes.Values | ForEach-Object { @{ id = $_; type = 'Scope' } }) }
  Write-Change "making the app '$AppName', which asks for the sign-in permissions only."
  $State.CreateSent = $true
  $State.App = Invoke-Admin POST 'applications' @{ displayName = $AppName; signInAudience = 'AzureADMyOrg'; requiredResourceAccess = @($access) }
  Add-PrivateValue $State.App.id, $State.App.appId

  Write-Change 'making its entry under Enterprise applications.'
  $State.Sp = Invoke-Admin POST 'servicePrincipals' @{ appId = $State.App.appId } 6
  Add-PrivateValue $State.Sp.id

  $graph = @((Invoke-Admin GET "servicePrincipals?`$filter=appId eq '$GraphAppId'").value)[0]
  Write-Change 'granting admin consent for the sign-in permissions.'
  Invoke-Admin POST 'oauth2PermissionGrants' @{ clientId = $State.Sp.id; consentType = 'AllPrincipals'; resourceId = $graph.id; scope = $Scopes.Keys -join ' ' } 6 | Out-Null

  $State.First = New-TrialCertificate (Get-Now).AddDays($FirstDays)
  Write-Change "adding the app's first certificate, which lasts $FirstDays days."
  Invoke-Admin PATCH "applications/$($State.App.id)" @{ keyCredentials = @(@{ type = 'AsymmetricX509Cert'; usage = 'Verify'; key = $State.First.Base64; displayName = 'Trial, first' }) } 6 | Out-Null
}

<# True once the app is gone, or when none was made. #>
function Remove-TrialApp {
  if (-not $State.App) {
    if (-not $State.CreateSent) { return $true }
    Write-Host "Microsoft's answer to making the app was lost or a refusal, so look for it: Entra admin center > App registrations > All applications > '$AppName'. If it is there, delete it."
    return $false
  }
  Write-Change "deleting the app '$AppName'."
  try {
    Invoke-Admin DELETE "applications/$($State.App.id)" $null 6 | Out-Null
    Write-Host 'Deleted the app. Microsoft keeps it under App registrations > Deleted applications for 30 days, where you can delete it for good.'
    return $true
  } catch {
    Write-Host "Microsoft didn't confirm that the app was deleted. Look for it, and delete it by hand: Entra admin center > App registrations > All applications > '$AppName' > Delete."
    return $false
  }
}

# ---- The five questions --------------------------------------------------------------------------------------------

function Get-ObjectAddress([string]$Id) { "/$Id" }
function Get-ClientAddress { "(appId='$($State.App.appId)')" }
$Renewed = { (Get-Now).AddDays($RenewedDays) }

<# True when the app may add a certificate: the other questions need it. #>
function Invoke-Question1 {
  $id = $State.App.id
  $got = Get-AppToken # first, so waiting for it doesn't use up addKey's own minutes
  if (-not $got.Token) {
    Add-Result 1 "Not known: Microsoft gave the app no token in $NewAppMinutes minutes, so the other questions were skipped." (Format-Answer 'token request' $got.Answer)
    return $false
  }
  $until = (Get-Now).AddMinutes($NewAppMinutes)
  $tries = 0
  while ($true) {
    $tries++
    $answer = Add-Key "a $RenewedDays-day certificate" (Get-ObjectAddress $id) $id $Renewed
    if ($answer.Ok -or (Get-Now) -ge $until) { break }
    Write-Host "  Not yet ($(Format-Answer 'the answer' $answer)). The app is new, so it is asked again."
    Start-Sleep -Seconds 20
  }
  $detail = "$(Format-Answer "addKey, $RenewedDays days" $answer) (try $tries)"
  if (-not $answer.Ok -and -not $answer.NoToken -and -not (Test-Busy $answer)) {
    # Tells a refusal of the length, by a limit set on the tenant, from a refusal to renew at all.
    $short = Add-Key "a $FirstDays-day certificate, to see whether the length was refused" (Get-ObjectAddress $id) $id { (Get-Now).AddDays($FirstDays) }
    $detail = @($detail, (Format-Answer "addKey, $FirstDays days" $short))
    if ($short.Ok) {
      Add-Result 1 "Not for $RenewedDays days, but the app could add one of $FirstDays days, so the length was refused. The other questions were skipped. If the tenant has a limit, raise it above $RenewedDays days and run this again." $detail
      return $false
    }
  }
  if (-not $answer.Ok) {
    $why = if ($answer.NoToken -or (Test-Busy $answer)) { 'Not known: Microsoft was busy or gave no answer' } else { "No, not in $NewAppMinutes minutes of trying" }
    Add-Result 1 "$why, so the other questions were skipped." $detail
    return $false
  }
  $State.Added = $answer.Certificate
  $keyId = if ($answer.Json) { $answer.Json['keyId'] }
  Add-Result 1 "Yes. The answer $(if ($keyId) { "holds the new key's id" } else { "does not hold the new key's id" })." $detail
  return $true
}

function Invoke-Question2 {
  $id = $State.App.id; $client = $State.App.appId
  $ways = @(
    @{ What = 'client ID in the proof only'; Address = Get-ObjectAddress $id; Issuer = $client }
    @{ What = 'client ID in the address only'; Address = Get-ClientAddress; Issuer = $id }
    @{ What = 'client ID in both'; Address = Get-ClientAddress; Issuer = $client }
  )
  $details = @(); $worked = @(); $unclear = $false
  foreach ($way in $ways) {
    $answer = Add-Key "a certificate, with the $($way.What)" $way.Address $way.Issuer $Renewed
    if (-not $answer.Ok) {
      Start-Sleep -Seconds 60 # Asked twice, so a server that hasn't heard of the app yet isn't taken for a no.
      $answer = Add-Key "a certificate, with the $($way.What), a second time" $way.Address $way.Issuer $Renewed
    }
    if ($answer.Ok) { $worked += $way.What } elseif ($answer.NoToken -or (Test-Busy $answer)) { $unclear = $true }
    $details += Format-Answer $way.What $answer
  }
  $said = if ($worked -contains 'client ID in both') { 'Yes, in the proof and in the address, so the Object ID is not needed.' }
    elseif ($unclear) { 'Not known: Microsoft was busy or gave no answer to at least one way.' }
    elseif ($worked.Count) { "Only in part, so the Object ID is still needed. This worked: $($worked -join '; ')." }
    else { 'No, the Object ID is needed in both.' }
  Add-Result 2 $said $details
}

function Invoke-Question3 {
  $id = $State.App.id; $madeUp = [guid]::NewGuid().ToString()
  Add-PrivateValue $madeUp
  $details = @(); $accepted = @(); $unclear = $false
  foreach ($wrong in @(@{ What = 'the Enterprise applications Object ID'; Id = $State.Sp.id }, @{ What = 'a made-up Object ID'; Id = $madeUp })) {
    foreach ($place in @(@{ What = 'in the proof and the address'; Address = Get-ObjectAddress $wrong.Id }, @{ What = 'in the proof only'; Address = Get-ObjectAddress $id })) {
      $what = "$($wrong.What), $($place.What)"
      $answer = Add-Key "a certificate, with $what" $place.Address $wrong.Id $Renewed
      if ($answer.Ok) { $accepted += $what } elseif ($answer.NoToken -or (Test-Busy $answer)) { $unclear = $true }
      $details += Format-Answer $what $answer
    }
  }
  $ids = if ($accepted.Count) { "Accepted with a wrong Object ID: $($accepted -join '; ')." }
    elseif ($unclear) { 'A wrong Object ID: not known, as Microsoft was busy or gave no answer at least once.' }
    else { 'A wrong Object ID was refused every time.' }

  $long = Add-Key "a $LongDays-day certificate" (Get-ObjectAddress $id) $id { (Get-Now).AddDays($LongDays) }
  if (-not $long.Ok) {
    Start-Sleep -Seconds 60 # Asked twice, as in question 2.
    $long = Add-Key "a $LongDays-day certificate, a second time" (Get-ObjectAddress $id) $id { (Get-Now).AddDays($LongDays) }
  }
  $details += Format-Answer "a $LongDays-day certificate" $long
  $length = if ($long.Ok) { "$LongDays days was accepted: no limit was met." } elseif ($long.NoToken -or (Test-Busy $long)) { "$LongDays days: not known." } else { "$LongDays days was refused." }

  $twice = Add-Key "question 1's certificate a second time" (Get-ObjectAddress $id) $id $null $State.Added
  $details += Format-Answer 'the same certificate twice' $twice
  $same = if ($twice.Ok) { 'The same one twice was accepted.' } elseif ($twice.NoToken -or (Test-Busy $twice)) { 'The same one twice: not known.' } else { 'The same one twice was refused.' }
  Add-Result 3 "$ids $length $same" $details
}

function Invoke-Question4 {
  $id = $State.App.id
  $added = Add-Key 'a new certificate, to time' (Get-ObjectAddress $id) $id $Renewed
  if (-not $added.Ok) { Add-Result 4 'Not known: the certificate to time was not added.' (Format-Answer 'addKey' $added); return }
  $start = Get-Now
  Write-Host "Asking for a token with it for $PollMinutes minutes. Leave this window open and the computer awake."
  $first = $null; $before = 0; $again = 0; $after = 0; $silent = 0; $lastBefore = $null; $refusals = [ordered]@{}; $lastRefusal = 0; $told = 0
  $heard = 0; $gap = 0 # the last answer, and the longest time without one: the computer slept, or its network was gone
  while (((Get-Now) - $start).TotalMinutes -lt $PollMinutes) {
    $answer = Request-Token $added.Certificate
    $seconds = [int]((Get-Now) - $start).TotalSeconds
    if (Test-Busy $answer) { $silent++ } else { $gap = [Math]::Max($gap, $seconds - $heard); $heard = $seconds }
    if ($answer.Ok) {
      if ($null -eq $first) { $first = $seconds; Write-Host "  Accepted after $seconds seconds. Still asking, to see whether it is ever refused again." } else { $again++ }
    } elseif (Test-Busy $answer) { }
    elseif ($null -eq $first) { $before++; $lastBefore = $answer }
    else { $after++; $lastRefusal = $seconds; $refusals[(Format-Answer 'refused after the first success' $answer)] = $true }
    if ($seconds -ge $told + 600) { $told = $seconds; Write-Host "  $([int]($seconds / 60)) minutes so far." }
    Start-Sleep -Seconds $(if ($seconds -lt 300) { 10 } else { 30 })
  }
  $gap = [Math]::Max($gap, [int]((Get-Now) - $start).TotalSeconds - $heard)
  $watched = $gap -le 300
  $details = @("refused before the first success: $before")
  if ($lastBefore) { $details += Format-Answer 'the last of those' $lastBefore }
  if ($null -ne $first) {
    $details += "accepted after the first success: $again"
    $details += "refused after the first success: $after$(if ($after) { ", the last $lastRefusal seconds after adding" })"
    $details += @($refusals.Keys)
  }
  $details += "busy or no answer: $silent; the longest time without an answer: $gap seconds"
  $said = if ($null -eq $first) { if ($watched) { "It never worked in $PollMinutes minutes." } else { "Not known: it never worked, but Microsoft didn't answer for part of the time." } }
    else {
      $then = if ($after) { "It was refused again after that, $after $(if ($after -eq 1) { 'time' } else { 'times' })." }
        elseif ($watched) { "It was not refused again in $PollMinutes minutes." }
        else { "Whether it was refused again is not known: Microsoft didn't answer for part of the time." }
      "$first seconds after adding. $then"
    }
  Add-Result 4 $said $details
}

<# The key's id as the administrator reads it, for when addKey's answer doesn't hold it. #>
function Find-KeyId($Certificate) {
  $hashes = @([Convert]::ToBase64String($Certificate.Sha1), [Convert]::ToHexString($Certificate.Sha1), [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Convert]::ToHexString($Certificate.Sha1))))
  for ($try = 1; $try -le 6; $try++) {
    $keys = @((Invoke-Admin GET "applications/$($State.App.id)?`$select=keyCredentials" $null 3).keyCredentials)
    $found = $keys | Where-Object { $_.key -eq $Certificate.Base64 -or $_.customKeyIdentifier -in $hashes } | Select-Object -First 1
    if ($found) { return "$($found.keyId)" }
    Start-Sleep -Seconds 10
  }
  return $null
}

function Invoke-Question5 {
  $id = $State.App.id
  $added = Add-Key "a certificate that lasts $ExpiringMinutes minutes" (Get-ObjectAddress $id) $id { (Get-Now).AddMinutes($ExpiringMinutes) }
  $details = @(Format-Answer "addKey, $ExpiringMinutes minutes" $added)
  if (-not $added.Ok) { Add-Result 5 "Not known: Microsoft didn't add a certificate that lasts $ExpiringMinutes minutes." $details; return }
  $keyId = if ($added.Json) { $added.Json['keyId'] }
  if (-not $keyId) {
    try { $keyId = Find-KeyId $added.Certificate } catch { $details += "reading the key's id as the administrator: $(Remove-PrivateDetail (Get-FailureText $_))" }
    if ($keyId) { $details += "the key's id came from the administrator's sign-in, as addKey's answer held none" }
  }
  if (-not $keyId) { Add-Result 5 "Not known: the key's id couldn't be found." $details; return }
  Add-PrivateValue $keyId
  $until = $added.Certificate.NotAfter.AddMinutes($ExpiredWaitMinutes)
  Write-Host "Waiting $([int][Math]::Ceiling(($until - (Get-Now)).TotalMinutes)) minutes for it to expire."
  while ((Get-Now) -lt $until) { Start-Sleep -Seconds 15 }

  $lost = $false
  for ($try = 1; ; $try++) {
    Write-Change 'asking Microsoft, as the app, to remove the expired certificate.'
    $answer = Send-KeyCall 'removeKey' (Get-ObjectAddress $id) $id @{ keyId = $keyId }
    if ($try -ge 3 -or -not (Test-Busy $answer)) { break }
    $lost = $true
    Start-Sleep -Seconds 15
  }
  $details += Format-Answer "removeKey, $ExpiredWaitMinutes minutes after it expired" $answer
  $said = if ($answer.Ok) { 'Yes.' }
    elseif ($answer.NoToken -or (Test-Busy $answer)) { 'Not known: Microsoft was busy or gave no answer.' }
    elseif ($lost) { 'Not known: refused, but an earlier try got no clear answer and may have removed it.' }
    else { 'No.' }
  Add-Result 5 $said $details
}

# ---- The run -------------------------------------------------------------------------------------------------------

function Show-Plan {
  Write-Host 'Dry run: nothing is called and nothing is changed. A real run would:'
  $steps = @(
    'Sign you in to the test tenant in the browser, for this window only.'
    "Stop if an app named '$AppName' exists."
    "Make the app '$AppName' and its entry under Enterprise applications."
    "Grant it admin consent for $($Scopes.Keys -join ', '), and nothing else."
    "Add its first certificate, which lasts $FirstDays days."
    "Question 1: as the app, add a $RenewedDays-day certificate, trying for up to $NewAppMinutes minutes. If Microsoft refuses, skip to the clean-up."
    'Question 2: as the app, add certificates with the client ID in the proof, in the address, and in both.'
    "Question 3: as the app, try two wrong Object IDs, a $LongDays-day certificate, and question 1's certificate again."
    "Question 4: as the app, add a certificate and ask for a token with it for $PollMinutes minutes."
    "Question 5: as the app, add a certificate that lasts $ExpiringMinutes minutes, wait for it to expire, and remove it."
    'Print the results to paste, delete the app, and sign out.'
  )
  for ($i = 0; $i -lt $steps.Count; $i++) { Write-Host "  $($i + 1). $($steps[$i])" }
}

<# True when every question was reached and the app is gone. #>
function Invoke-Trial {
  $stopped = 'it was interrupted.'
  $clean = $false
  Add-PrivateValue "$TenantId", $AppName
  try {
    Write-Host 'Sign in as an administrator of the test tenant, in the window that opens. It may be behind this one.'
    Connect-MgGraph -TenantId "$TenantId" -Scopes 'Application.ReadWrite.All', 'DelegatedPermissionGrant.ReadWrite.All' -ContextScope Process -NoWelcome
    $context = Get-MgContext
    if ("$($context.TenantId)" -ne "$TenantId") { throw 'You signed in to another tenant. Run this again and sign in to the test tenant. Nothing was changed.' }
    if ($context.Account) { Add-PrivateValue $context.Account, ($context.Account -split '@')[-1] }
    # The tenant's own names, to take out of the results. Not every sign-in may read them.
    try { foreach ($o in (Invoke-Admin GET 'organization?$select=displayName,verifiedDomains').value) { Add-PrivateValue (@($o.displayName) + @($o.verifiedDomains | ForEach-Object { $_.name })) } } catch { Write-Verbose 'Not read.' }
    New-TrialApp
    if (Invoke-Question1) {
      Invoke-Question2
      Invoke-Question3
      Invoke-Question4
      Invoke-Question5
    }
    $stopped = ''
  } catch {
    $stopped = Remove-PrivateDetail (Get-FailureText $_)
    # Before the app there is nothing to paste, so the reason is shown whole.
    if (-not $State.CreateSent) { Write-Host (Get-FailureText $_) }
  } finally {
    # Runs after a failure and after Ctrl+C too. The results come first: deleting can fail or wait for a new sign-in.
    if ($State.CreateSent) {
      Write-Host ''
      Get-ResultsBlock $stopped | ForEach-Object { Write-Host $_ }
      Write-Host ''
      Write-Host 'Read the lines between the markers once, then paste them on issue #338. Wait for the clean-up below to end.'
    }
    $clean = Remove-TrialApp
    try { Disconnect-MgGraph | Out-Null } catch { Write-Host 'Close this window to end the sign-in.' }
    foreach ($rsa in $State.Keys) { $rsa.Dispose() }
  }
  return $clean -and -not $stopped
}

# Dot-sourced, it only defines its functions: the tests read them that way.
if ($MyInvocation.InvocationName -eq '.') { return }

if ($DryRun) { Show-Plan; exit 0 }
if (-not (Get-Module -ListAvailable -Name Microsoft.Graph.Authentication)) {
  Write-Host 'This script needs the Microsoft Graph PowerShell module. Install it with:'
  Write-Host '  Install-Module Microsoft.Graph.Authentication -Scope CurrentUser'
  exit 2
}
if (Invoke-Trial) { exit 0 } else { exit 1 }
