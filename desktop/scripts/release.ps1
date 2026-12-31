#Requires -Version 7.2
param([switch]$Publish, [switch]$CheckOnly, [string]$AndroidSerial)
. "$PSScriptRoot/upgrade.ps1"
$repo = 'testdemo2026/tgwebk'
$root = [IO.Path]::GetFullPath("$PSScriptRoot/../..")
$desktop = Join-Path $root 'desktop/release'
$android = Join-Path $root 'android/release'
$phase = 'preflight'
try {
  if (!$IsWindows -or (($Publish -or $AndroidSerial) -and $CheckOnly)) { throw 'Invalid mode' }
  # Keep GitHub credentials out of process arguments, application environments and artifacts.
  $token = $env:GH_TOKEN ?? $env:GITHUB_TOKEN ?? $env:GITHUB_API_KEY
  $env:GH_TOKEN = $env:GITHUB_TOKEN = $env:GITHUB_API_KEY = $null
  Set-Location -LiteralPath $root
  & node desktop/scripts/private-files.cjs
  if ($LASTEXITCODE) { throw 'Private files' }
  $version = (Get-Content -LiteralPath desktop/package.json -Raw | ConvertFrom-Json).version
  if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid version' }
  $tag = "desktop-v$version"
  $zip = Join-Path $desktop "tgwebk-$version-x64-Folder-Portable.zip"
  $apk = Join-Path $android "tgwebk-$version-Android-debug-signed.apk"
  $new = Join-Path $desktop "tgwebk-$version-Portable"
  $api = "https://api.github.com/repos/$repo"
  if ($Publish) { [void][IO.Directory]::CreateDirectory($android) }
  foreach ($dir in $desktop, $android) { Assert-LocalItem $dir $true }
  if ($Publish) {
    if (!$token) { throw 'Missing GitHub credentials' }
    $phase = 'clean main, remote tag and CI'
    $head = git rev-parse HEAD
    if ($LASTEXITCODE -or !$head -or (git status --porcelain) -or (git branch --show-current) -ne 'main' -or
        (git remote get-url origin) -ne "https://github.com/$repo.git") { throw 'Unexpected checkout' }
    $refs = git ls-remote origin refs/heads/main "refs/tags/$tag" "refs/tags/$tag^{}"
    $prefix = $head + [char]9
    if ($LASTEXITCODE -or ($prefix + 'refs/heads/main') -notin $refs -or
        (($prefix + "refs/tags/$tag") -notin $refs -and ($prefix + "refs/tags/$tag^{}") -notin $refs)) { throw 'Unexpected remote' }
    $runs = (Invoke-RestMethod "$api/actions/runs?head_sha=$head&event=push").workflow_runs
    if (($runs | Where-Object name -eq 'Source boundaries' | Select-Object -First 1).conclusion -ne 'success') {
      throw 'CI is incomplete'
    }
    $phase = 'verified Android debug build'
    & node android/scripts/verify-apk.mjs *> $null
    if ($LASTEXITCODE) { throw 'Unexpected Android build' }
    $built = Join-Path $root 'android/app/build/outputs/apk/debug/app-debug.apk'
    if (!(Test-Path -LiteralPath $apk)) { [IO.File]::Copy($built, $apk, $false) }
    Assert-LocalItem $apk $false
    $hash = (Get-FileHash -LiteralPath $apk).Hash.ToLowerInvariant()
    if ($hash -ne (Get-FileHash -LiteralPath $built).Hash) { throw 'Wrong APK' }
    if (!(Test-Path -LiteralPath "$apk.sha256")) {
      [IO.File]::WriteAllText("$apk.sha256", "$hash  $([IO.Path]::GetFileName($apk))" + [char]10)
    }
  }
  $phase = 'ZIP, ASAR and APK verification'
  $compare = @{}
  if (!$CheckOnly) {
    Assert-LocalItem $new $true
    if (Get-ChildItem -LiteralPath $new -Force | Where-Object { $_.Name -in $profileDirs -or ($_.PSIsContainer -and $_.Name -notin 'locales','resources') }) {
      throw 'Already used'
    }
    $compare.CompareFolder = $new
  }
  $assets = $zip, "$zip.sha256", $apk, "$apk.sha256"
  foreach ($file in $assets) { Assert-LocalItem $file $false }
  & "$PSScriptRoot/verify-package.ps1" -Archive $zip -Version $version @compare
  $package = [IO.Compression.ZipFile]::OpenRead($apk)
  try {
    if (!$package.GetEntry('AndroidManifest.xml') -or !$package.GetEntry('assets/web/index.html') -or
        ($package.Entries.FullName -match '(^|/)(Login|Data|Downloads|Transfers|Cache|Logs|\.env[^/]*)(/|$)|\.(key|jks|keystore|session|sqlite|log|pem)$')) {
      throw 'Unexpected APK contents'
    }
  } finally { $package.Dispose() }
  if ($Publish -or $AndroidSerial) {
    $tools = (Get-ChildItem -Directory -LiteralPath "$env:ANDROID_HOME/build-tools" |
      Where-Object Name -match '^\d+\.\d+\.\d+$' | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1).FullName
    $info = & "$tools/aapt2.exe" dump badging $apk
    if ($LASTEXITCODE -or $info[0] -notmatch ("^package: name='org\.tweb\.android' .*versionName='" + [regex]::Escape($version) + "'")) {
      throw 'Unexpected APK version'
    }
    & "$tools/apksigner.bat" verify $apk *> $null
    if ($LASTEXITCODE) { throw 'Invalid APK signature' }
  }
  $digests = @{}
  foreach ($file in $assets) {
    $name = [IO.Path]::GetFileName($file)
    $hash = (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()
    if (!$name.EndsWith('.sha256') -and [IO.File]::ReadAllText("$file.sha256").TrimEnd() -cne "$hash  $name") { throw 'Digest mismatch' }
    $digests[$name] = "sha256:$hash"
  }
  if ($Publish) {
    $phase = 'GitHub draft release and attachment verification'
    $headers = @{Authorization = "Bearer $token"}
    $body = @{tag_name = $tag; name = "tgwebk $version"; draft = $true; generate_release_notes = $true} | ConvertTo-Json
    $draft = Invoke-RestMethod "$api/releases" -Method Post -Headers $headers -Body $body -ContentType 'application/json'
    if (!$draft.draft -or $draft.tag_name -cne $tag -or !$draft.id) { throw 'Unexpected draft' }
    foreach ($file in $assets) {
      $name = [IO.Path]::GetFileName($file)
      $url = "https://uploads.github.com/repos/$repo/releases/$($draft.id)/assets?name=$name"
      $uploaded = Invoke-RestMethod $url -Method Post -Headers $headers -InFile $file -ContentType 'application/octet-stream'
      if ($uploaded.digest -cne $digests[$name]) { throw 'Upload mismatch' }
    }
    [void](Invoke-RestMethod "$api/releases/$($draft.id)" -Method Patch -Headers $headers -Body '{"draft":false}' -ContentType 'application/json')
  }
  $phase = 'published Release and attachment digests'
  $release = Invoke-RestMethod "$api/releases/tags/$tag"
  if ($release.draft -or $release.prerelease -or $release.tag_name -cne $tag -or $release.assets.Count -ne $assets.Count) {
    throw 'Unexpected release'
  }
  foreach ($key in $digests.Keys) {
    $asset = @($release.assets | Where-Object name -CEQ $key)
    if ($asset.Count -ne 1 -or $asset[0].digest -cne $digests[$key]) { throw 'Remote file differs' }
  }
  Write-Host "Verified $tag and four published SHA-256 digests."
  if ($AndroidSerial) {
    $phase = 'Android in-place update'
    $adb = "$env:ANDROID_HOME/platform-tools/adb.exe"
    $installed = & $adb -s $AndroidSerial shell pm path org.tweb.android
    if ($LASTEXITCODE -or !(@($installed) -match '^package:')) { throw 'Application missing' }
    # Android enforces signing continuity and rejects downgrades. No fallback to uninstall or clear.
    $status = & $adb -s $AndroidSerial install -r $apk
    if ($LASTEXITCODE -or 'Success' -notin @($status)) { throw 'Cannot update application' }
    $nonce = [guid]::NewGuid().ToString('N')
    & $adb -s $AndroidSerial shell am start -W -n org.tweb.android/.MainActivity --es verify_upgrade $nonce *> $null
    if ($LASTEXITCODE) { throw 'Android launch failed' }
    $phase = 'Android login verification'
    for ($i = 0; $i -lt 90; $i++) {
      Start-Sleep -Seconds 1
      $receipt = & $adb -s $AndroidSerial shell run-as org.tweb.android cat cache/.upgrade-receipt 2>$null
      if (!$LASTEXITCODE -and $receipt -ceq $nonce) { break }
    }
    if ($i -eq 90) { throw 'Android login unverified' }
    Write-Host 'Verified restored Android login.'
  } elseif (!$CheckOnly) {
    Write-Host 'No Android device selected. Only the release APK was verified.'
  }
  if (!$CheckOnly) {
    $phase = 'local version and profile selection'
    Invoke-LocalUpgrade $desktop $android $version
  }
} catch {
  [Console]::Error.WriteLine("Release stopped during $phase. Inspect the current and previous installations before retrying.")
  exit 1
}
