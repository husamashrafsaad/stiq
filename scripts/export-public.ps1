#requires -Version 5.1
<#
.SYNOPSIS
  Build the public STIQ source mirror from this private repo.

.DESCRIPTION
  Copies ONLY files that `git ls-files` reports as tracked, minus an explicit denylist,
  then rewrites deployment-specific constants to placeholders and refuses to emit the
  tree if a secret survives the scan.

  Copying from `git ls-files` (not the working tree) is the primary safety property:
  untracked material -- APK builds, investigation dirs, SSH keys, .env files -- cannot
  reach the public tree even if the denylist misses it.

.EXAMPLE
  pwsh -File scripts/export-public.ps1 -Force
  pwsh -File scripts/export-public.ps1 -Dest D:\somewhere-else -Force
#>
[CmdletBinding()]
param(
    [string] $Source = 'D:\stiq',
    [string] $Dest   = 'D:\stiq-public',
    # Required to overwrite an existing export directory.
    [switch] $Force
)

$ErrorActionPreference = 'Stop'

# Written into $Dest so -Force can only ever wipe a directory this script created.
$MarkerName = '.stiq-public-export'

# ---------------------------------------------------------------------------
# 1. DENYLIST -- tracked paths that must NOT reach the public mirror.
#    Matched (regex, case-insensitive) against the git-relative, forward-slash path.
# ---------------------------------------------------------------------------
$Deny = @(
    # --- build/agent/tooling bloat ------------------------------------------
    '^\.a3buildtmp/'                      # Metro cache + JNA DLLs, 1500+ files
    '^graphify-out/'                       # knowledge-graph dumps + prompt transcripts
    '^token-analysis/'                     # internal analysis round
    '^\.codex/'                            # agent skill definitions
    '^\.claude/'
    '^\.claude_review_diff\.txt$'
    '^AGENTS\.md$'                         # agent operating instructions
    '^client/CLAUDE\.md$'
    '^docs/superpowers/'                   # agent plans/specs

    # --- binaries & local artifacts -----------------------------------------
    '\.apk$'
    '^stiq-relay-embedlen'
    '^stiq_.*\.png$'                       # loose prod screenshots
    '^server-cmd\.py$'
    '^outputs/'
    '^diagnostics/'
    '^simulator/'
    '^investigations-'

    # --- internal handoffs / audits -----------------------------------------
    # Every top-level *.md except the allowlist below. These are agent handoffs,
    # security audits, and incident writeups: they carry the production server IP,
    # ops history, and known-weakness inventories.
    '^[^/]+\.md$'
    '^docs/HANDOFF\.md$'
    '^client/CLIENT_C7_READMETER_HANDOFF\.md$'

    # --- production-box operations ------------------------------------------
    '^relay/deploy/.*\.py$'                # 13 scripts hardwired to the prod host
    '^deploy/RUNBOOK_SINGLE_ONION\.md$'    # 442-line ops journal of the live relay
                                           # (generic procedure ships as deploy/SINGLE_ONION.md)

    # --- this tool itself -----------------------------------------------------
    # The sanitizer table below holds the production onion addresses and server IP in
    # cleartext, so exporting this script would publish exactly what it exists to remove.
    # It is untracked today, which is why it has never been emitted; this rule is what
    # keeps that true if it is ever committed. (The scan gate would also catch it, but as
    # a confusing self-block rather than a clean exclusion.)
    '^scripts/export-public\.ps1$'
    '^scripts/public-assets/'              # overlaid at the tree root, not shipped nested

    # --- key material (belt-and-braces; none of these are tracked today) -----
    '^stiq-server-key'
    '\.pem$'
    '\.nsec$'
    '(^|/)\.env($|\.)'
    '(^|/)secrets/'
    'hs_ed25519_'
    '(^|/)invites\.json$'
)

# Survives the blanket top-level *.md deny above.
$KeepAnyway = @(
    '^README\.md$'
    '^PLAN\.md$'
    '^BUILDING\.md$'      # build traps + per-component build instructions
    '^WHITELABEL\.md$'    # rebrand guide: which `stiq` strings are brand vs wire protocol
)

# ---------------------------------------------------------------------------
# 2. SANITIZE -- deployment-specific constants rewritten to placeholders.
#    The onion replacement is a valid 56-char v3 address shape ([a-z2-7]) so the
#    client's address validators still exercise their real code paths.
# ---------------------------------------------------------------------------
$PlaceholderOnion = 'stiqexamplerelayonionaddressfortestsonly2345672345672345'
if ($PlaceholderOnion.Length -ne 56 -or $PlaceholderOnion -notmatch '^[a-z2-7]{56}$') {
    throw "Placeholder onion must be 56 chars of [a-z2-7] or address validators will reject it."
}
$Sanitize = [ordered]@{
    '3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd' = $PlaceholderOnion
    '3dfoj2ubybxzgbaphzqmd3nvpfrqdonn3pdtqd4amnmu4jegbunos7qd' = $PlaceholderOnion
    '43.98.175.213'                                            = '203.0.113.10'  # RFC 5737 TEST-NET-3
    # The operator's real first name, used as a display-name fixture in the client tests.
    "'Husam'"                                                  = "'Test User'"
    # The break-glass SSH-over-Tor recovery scripts name the operator's own key file in their
    # usage hints. The scripts themselves are generic and worth shipping; the key name is not.
    '~/.ssh/id_stiq'                                           = '~/.ssh/<your-key>'
    # The test names around the issuer key describe it as the REAL production key. Once the key
    # below is swapped that description is false, so it is rewritten with it.
    'REAL production issuer key'                               = 'sample issuer key'
    'REAL issuer key'                                          = 'sample issuer key'
    'REAL_ISSUER_SPKI_B64'                                     = 'SAMPLE_ISSUER_SPKI_B64'
}

# The tracked `issuer/issuer_public.b64` is the PUBLIC half of the reference deployment's issuer
# keypair, and it is also inlined as a fixture in the client's WebCrypto-shim test. It grants
# nothing -- enrolment needs an invite and the private key, which is not tracked -- but
# `cid = walletKeyFingerprint(issuerPublicKey)`, so it is that community's stable identifier and
# has no business in a public tree. Swap it for a throwaway key of identical shape.
#
# Read from the file rather than hardcoded, so a key rotation cannot silently un-sanitize.
# Consumers verified safe: `webcryptoShim.test.ts` asserts shim/native agreement on whatever SPKI
# it is handed (no pinned modulus); `draw_idempotency_test.mjs` and `roundtrip_test.mjs` only touch
# the key behind `existsSync(issuer_private.pem)`, which never ships.
$PlaceholderIssuerPub = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAp+Wh3BIjhSHOxVS8RlEWMpC9bSceiqf5Es+nC/NcdVpE7RKDVdo/T1AmspFfiQ1Z8YUC9zG5lI7oNXk7sf5PdVODQPV/S+GBV/EzyZ+9jEMdM3Y5ttX3yOpouYfHguhs5p0ZEAOnGL3mSybsO380e7llrQDqKPbDUoY5GCeujgyn6DNnFA72QevxWsuz9BGtkONdoUlNkr/Qaw2jbvl+aoHzffmQdd+S1v/AIt0dVX/yxR4Xy1KKWKX4A0G8D+Qs+3hA77Ckl02nVxk4t6pe+ZKTdDlkLlzrt5AVSkDd95O6RRjGdkgYuz9IUAzUM3LmBjkXyLrwudU1Iz0NJhbQjQIDAQAB'
$RealIssuerPubPath = Join-Path $Source 'issuer\issuer_public.b64'
if (Test-Path -LiteralPath $RealIssuerPubPath) {
    $RealIssuerPub = (Get-Content -LiteralPath $RealIssuerPubPath -Raw).Trim()
    if ($RealIssuerPub.Length -ne $PlaceholderIssuerPub.Length) {
        throw ("Issuer-key placeholder is {0} chars but the real key is {1}. Generate a matching " +
               "RSA-2048 SPKI -- a different modulus size changes the DER length and the shim " +
               "test asserts modulusLength === 2048." -f $PlaceholderIssuerPub.Length, $RealIssuerPub.Length)
    }
    $Sanitize[$RealIssuerPub] = $PlaceholderIssuerPub
} else {
    Write-Host "  WARN: issuer/issuer_public.b64 not found -- issuer-key sanitization skipped." -ForegroundColor Yellow
}

# ---------------------------------------------------------------------------
# 3. SCAN GATE -- if any of these appear in the emitted tree, the export FAILS.
# ---------------------------------------------------------------------------
$ScanPatterns = [ordered]@{
    'production relay onion'  = '3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd'
    'secondary prod onion'    = '3dfoj2ubybxzgbaphzqmd3nvpfrqdonn3pdtqd4amnmu4jegbunos7qd'
    'production server IP'    = '43\.98\.175\.213'
    # Requires a real base64 body after the header. A bare `-----BEGIN PRIVATE KEY-----`
    # literal is not a leak -- the issuer code and its tests use it to strip/emit PEM
    # armour around MOCK fixtures, and flagging those trains you to ignore the gate.
    'private key block'       = '-----BEGIN [A-Z ]*PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/=\r\n]{100,}'
    'nostr secret key (nsec)' = 'nsec1[023456789acdefghjklmnpqrstuvwxyz]{50,}'
    'operator home path'      = 'C:\\Users\\husam'
    # The mirror is published from an account deliberately separate from the operator's
    # personal identity. No form of that identity may appear in the tree, in a commit
    # message, or in commit metadata.
    'operator name'           = '(?i)\bhusam\b'
    'operator personal email' = '(?i)hhuussaammashraf|husamashrafsaad'
    'operator SSH key name'   = 'id_stiq|stiq-server-key'
    'AWS-style access key'    = 'AKIA[0-9A-Z]{16}'
    'GitHub token'            = 'gh[pousr]_[A-Za-z0-9]{30,}'
    'prod host in SSH target' = 'root@\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}'
}
# The reference deployment's issuer public key, added dynamically so it tracks the file rather
# than a copy of it. Sanitization above should already have removed every occurrence; this is the
# assertion that it did.
if ($RealIssuerPub) {
    $ScanPatterns['reference issuer public key'] = [regex]::Escape($RealIssuerPub)
}
# Per-pattern exemptions, for files where a match is the point rather than a leak.
$ScanExemptByPattern = @{
    # .gitignore names the SSH key pair precisely so it can never be committed.
    'operator SSH key name' = @('.gitignore')
}
# Filenames that must never exist in the emitted tree.
$ScanFileGlobs = @('*.apk', '*.pem', '*.key', '*.nsec', 'hs_ed25519_*', '.env', '.env.*', 'invites.json')
# `issuer/organizer_nostr.json` is a deliberately burnt test key derived from a public
# seed documented inside the file; it is provably not confidential. See SECURITY.md.
$ScanExempt = @('issuer/organizer_nostr.json')

# ===========================================================================
function Test-Denied {
    param([string] $Path)
    foreach ($k in $KeepAnyway) { if ($Path -match $k) { return $false } }
    foreach ($d in $Deny)       { if ($Path -match $d) { return $true  } }
    return $false
}

function Test-IsTextFile {
    param([string] $Path)
    $fs = [System.IO.File]::OpenRead($Path)
    try {
        $len = [int][Math]::Min(8192, $fs.Length)
        if ($len -eq 0) { return $true }
        $buf = New-Object byte[] $len
        [void]$fs.Read($buf, 0, $len)
        foreach ($b in $buf) { if ($b -eq 0) { return $false } }
        return $true
    } finally { $fs.Dispose() }
}

Write-Host "STIQ public export" -ForegroundColor Cyan
Write-Host "  source: $Source"
Write-Host "  dest:   $Dest`n"

if (-not (Test-Path (Join-Path $Source '.git'))) {
    throw "Source '$Source' is not a git repository."
}

# --- prepare destination ---------------------------------------------------
if (Test-Path $Dest) {
    $isOurs = Test-Path (Join-Path $Dest $MarkerName)
    $isEmpty = -not (Get-ChildItem -LiteralPath $Dest -Force | Where-Object { $_.Name -ne '.git' })
    if (-not $isEmpty -and -not $isOurs) {
        throw "Destination '$Dest' exists, is not empty, and was not created by this script. Refusing to touch it."
    }
    if (-not $Force -and -not $isEmpty) {
        throw "Destination '$Dest' already holds an export. Re-run with -Force to rebuild it."
    }
    # Junctions first, and by hand. `Remove-Item -Recurse` follows a directory junction
    # and deletes the TARGET's contents -- with client/node_modules junctioned back to the
    # main checkout, a plain recursive wipe here would destroy the private repo's deps.
    # [IO.Directory]::Delete($p, $false) unlinks the reparse point without traversing it.
    $links = Get-ChildItem -LiteralPath $Dest -Recurse -Force -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }
    foreach ($l in $links) {
        Write-Host "  unlinking junction: $($l.FullName)" -ForegroundColor DarkGray
        [System.IO.Directory]::Delete($l.FullName, $false)
    }
    # Keep .git so re-exports land as commits on the existing public history.
    Get-ChildItem -LiteralPath $Dest -Force |
        Where-Object { $_.Name -ne '.git' } |
        Remove-Item -Recurse -Force -Confirm:$false
} else {
    New-Item -ItemType Directory -Path $Dest -Force | Out-Null
}

# --- 1. select ------------------------------------------------------------
Push-Location $Source
try { $tracked = @(git ls-files) } finally { Pop-Location }
if ($LASTEXITCODE -ne 0 -or $tracked.Count -eq 0) { throw "git ls-files failed in '$Source'." }

$included = @()
$excluded = @()
foreach ($f in $tracked) {
    if (Test-Denied $f) { $excluded += $f } else { $included += $f }
}

Write-Host ("  tracked: {0}   included: {1}   excluded: {2}" -f $tracked.Count, $included.Count, $excluded.Count)

# --- 2. copy --------------------------------------------------------------
foreach ($f in $included) {
    $src = Join-Path $Source ($f -replace '/', '\')
    if (-not (Test-Path -LiteralPath $src)) { continue }   # tracked but deleted in worktree
    $dst = Join-Path $Dest ($f -replace '/', '\')
    $dir = Split-Path $dst -Parent
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    Copy-Item -LiteralPath $src -Destination $dst -Force
}

# --- 3. overlay public-only assets ----------------------------------------
$assets = Join-Path $Source 'scripts\public-assets'
$assetCount = 0
if (Test-Path $assets) {
    foreach ($a in Get-ChildItem -LiteralPath $assets -File) {
        Copy-Item -LiteralPath $a.FullName -Destination (Join-Path $Dest $a.Name) -Force
        $assetCount++
    }
}
Write-Host ("  public assets overlaid: {0}" -f $assetCount)

# --- 4. sanitize ----------------------------------------------------------
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$sanitized = @()
foreach ($file in Get-ChildItem -LiteralPath $Dest -Recurse -File -Force) {
    if ($file.FullName -like "*\.git\*") { continue }
    if (-not (Test-IsTextFile $file.FullName)) { continue }
    $text = [System.IO.File]::ReadAllText($file.FullName)
    $orig = $text
    # Case-INSENSITIVE, case-PRESERVING. `.onion` addresses are case-insensitive, and the
    # issuer suite deliberately asserts the all-caps form is accepted -- a plain
    # String.Replace missed that occurrence and published the production onion. Matching
    # case-insensitively closes the hole; echoing the matched casing keeps the assertion
    # exercising the uppercase path instead of silently retiring it.
    foreach ($k in $Sanitize.Keys) {
        $repl = $Sanitize[$k]
        $text = [regex]::Replace(
            $text,
            [regex]::Escape($k),
            { param($m) if ($m.Value -cmatch '[a-z]') { $repl } else { $repl.ToUpperInvariant() } },
            [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    }
    if ($text -ne $orig) {
        [System.IO.File]::WriteAllText($file.FullName, $text, $utf8NoBom)
        $sanitized += $file.FullName.Substring($Dest.Length + 1).Replace('\', '/')
    }
}
Write-Host ("  files sanitized: {0}" -f $sanitized.Count)
foreach ($s in $sanitized) { Write-Host "      $s" -ForegroundColor DarkGray }

Set-Content -LiteralPath (Join-Path $Dest $MarkerName) `
    -Value "Generated by scripts/export-public.ps1 in the private STIQ repo. Do not edit this tree by hand." `
    -Encoding utf8

# The marker and any junctioned deps are local scaffolding, not part of the mirror.
$gi = Join-Path $Dest '.gitignore'
Add-Content -LiteralPath $gi -Encoding utf8 -Value @"

# Local export scaffolding (see scripts/export-public.ps1 in the source repo)
$MarkerName
"@

# --- un-ignore files that are tracked upstream but matched by the copied .gitignore ---
# `git ls-files` lists tracked files even when .gitignore matches them (ignore rules never
# untrack). Copying that list here, then committing with `git add -A` under the SAME
# .gitignore, silently drops every such file -- which is how issuer/package-lock.json went
# missing and broke CI's setup-node step. Emit explicit negations so the mirror can commit
# exactly what it copied.
if (-not (Test-Path (Join-Path $Dest '.git'))) {
    Push-Location $Dest
    try { git init -b main --quiet } finally { Pop-Location }
}
# Ask the SOURCE repo directly for tracked-but-ignored files. Deliberately not
# `git check-ignore --stdin`: PowerShell 5.1 prepends a UTF-8 BOM when piping a string to a
# native command's stdin, which glues a BOM onto the first path and makes git misjudge it.
$ignoredCopies = @()
Push-Location $Source
try {
    $trackedIgnored = @(git ls-files --cached --ignored --exclude-standard)
} finally { Pop-Location }
$ignoredCopies = @($trackedIgnored | Where-Object { $included -contains $_ })

if ($ignoredCopies.Count -gt 0) {
    $lines = @('', '# Tracked upstream but matched by the rules above -- part of the published product.')
    foreach ($p in ($ignoredCopies | Sort-Object)) { $lines += "!$p" }
    Add-Content -LiteralPath $gi -Encoding utf8 -Value ($lines -join "`n")
    Write-Host ("  un-ignored {0} tracked-but-matched file(s):" -f $ignoredCopies.Count) -ForegroundColor Yellow
    foreach ($p in ($ignoredCopies | Sort-Object)) { Write-Host "      !$p" -ForegroundColor DarkGray }

    # Prove the negations actually took effect -- a negation cannot resurrect a file whose
    # parent directory is excluded, and failing silently here is the bug we just fixed.
    $stillIgnored = @()
    Push-Location $Dest
    try {
        foreach ($p in $ignoredCopies) {
            git check-ignore -q -- $p
            if ($LASTEXITCODE -eq 0) { $stillIgnored += $p }   # exit 0 == still ignored
        }
    } finally { Pop-Location }
    if ($stillIgnored.Count -gt 0) {
        throw ("Negation failed for: {0}. A parent directory is probably excluded." -f ($stillIgnored -join ', '))
    }
}

# --- 5. scan gate ---------------------------------------------------------
Write-Host "`n  scanning emitted tree..." -ForegroundColor Cyan
$violations = @()

foreach ($g in $ScanFileGlobs) {
    foreach ($hit in Get-ChildItem -LiteralPath $Dest -Recurse -File -Force -Filter $g -ErrorAction SilentlyContinue) {
        $rel = $hit.FullName.Substring($Dest.Length + 1).Replace('\', '/')
        if ($rel -like '.git/*') { continue }
        if ($ScanExempt -contains $rel) { continue }
        $violations += "FORBIDDEN FILE  $rel  (matched '$g')"
    }
}

foreach ($file in Get-ChildItem -LiteralPath $Dest -Recurse -File -Force) {
    $rel = $file.FullName.Substring($Dest.Length + 1).Replace('\', '/')
    if ($rel -like '.git/*') { continue }
    if ($ScanExempt -contains $rel) { continue }
    if (-not (Test-IsTextFile $file.FullName)) { continue }
    $text = [System.IO.File]::ReadAllText($file.FullName)
    foreach ($name in $ScanPatterns.Keys) {
        if ($ScanExemptByPattern.ContainsKey($name) -and ($ScanExemptByPattern[$name] -contains $rel)) { continue }
        # IgnoreCase is load-bearing: the first published export leaked the production
        # onion in all-caps because both the sanitizer and this gate were case-sensitive.
        # Every pattern here is safe to widen -- bech32 and base32 are case-insensitive,
        # and a lowercase PEM header still has to carry a real base64 body to match.
        $m = [regex]::Match($text, $ScanPatterns[$name],
                            [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
        if ($m.Success) {
            $line = ($text.Substring(0, $m.Index) -split "`n").Count
            $violations += ("SECRET  {0}:{1}  [{2}]" -f $rel, $line, $name)
        }
    }
}

if ($violations.Count -gt 0) {
    Write-Host "`nEXPORT BLOCKED -- $($violations.Count) violation(s):" -ForegroundColor Red
    $violations | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
    throw "Export gate failed. Nothing was published; fix the denylist or the source and re-run."
}

$emitted = @(Get-ChildItem -LiteralPath $Dest -Recurse -File -Force |
    Where-Object { $_.FullName -notlike "*\.git\*" })
$mb = [math]::Round(($emitted | Measure-Object Length -Sum).Sum / 1MB, 1)

Write-Host "`n  SCAN CLEAN" -ForegroundColor Green
Write-Host ("  emitted: {0} files, {1} MB" -f $emitted.Count, $mb)
Write-Host "`nNext: verify (client typecheck+tests, relay build+tests), then commit and push." -ForegroundColor Cyan
