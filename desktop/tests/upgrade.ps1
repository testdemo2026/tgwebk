param([Parameter(Mandatory)][string]$Sandbox)
. "$PSScriptRoot/../scripts/upgrade.ps1"
if (!(Split-Path $Sandbox -Leaf).StartsWith('tgwebk-upgrade-') -or (Get-ChildItem -LiteralPath $Sandbox -Force)) {
  throw 'Tests need an empty temporary directory'
}

# The client and recycle bin are simulated. All inventory, file copies, junctions
# and failure checks run against real NTFS directories.
function Request-PortableExit($Old) {}
function Assert-Offline {
  if ($case -eq 'busy') { throw 'Exit tgwebk first' }
}
function Start-Sleep($Seconds) {}
function Start-Process($FilePath, $WorkingDirectory, $ArgumentList, [switch]$PassThru) {
  $New = $WorkingDirectory
  if ($FilePath -ne "$New\tgwebk.exe" -or $ArgumentList -notmatch '^--verify-upgrade=([a-f0-9]{32})$') { throw 'Invalid launcher' }
  $receipt = "$New\.upgrade-$($Matches[1])"
  if ($case -eq 'missing') { [IO.File]::WriteAllText("$New\.upgrade-stale", '42') }
  elseif ($case -eq 'wrong-process') { [IO.File]::WriteAllText($receipt, '43') }
  elseif ($case -ne 'timeout') { [IO.File]::WriteAllText($receipt, '42') }
  if ($case -eq 'source-change') { [IO.File]::WriteAllText("$sourcePath\Data\later", 'later') }
  if ($case -eq 'link-back') {
    [IO.Directory]::Delete("$New\Data\Chromium\Local Storage")
    [void](New-Item -ItemType Junction -Path "$New\Data\Chromium\Local Storage" -Target "$sourcePath\Login\Telegram\Local Storage")
  }
  return @{Path = "$New\tgwebk.exe"; HasExited = ($case -eq 'exited'); Id = 42}
}
function Assert-Client($Client, $New) {
  if ($Client.HasExited -or $Client.Path -ne "$New\tgwebk.exe") { throw 'Unexpected process' }
}
function Move-ReleaseToRecycleBin($Root, $Item) {
  if ($Root -notin @($desktopRoot, $apkRoot) -or $Item.FullName -ne (Join-Path $Root $Item.Name)) { throw 'Outside fixture' }
  Move-Item -LiteralPath $Item.FullName -Destination $bin -ErrorAction Stop
}
$copy = ${function:Copy-PortableProfile}
function Copy-PortableProfile($Old,$New,$Source) {
  if ($case -eq 'locked-file') {
    $blocked = [IO.File]::Open("$Old\Login\sample", 'Open', 'Read', 'None')
    try { & $copy $Old $New $Source } finally { $blocked.Dispose() }
  } else { & $copy $Old $New $Source }
  if ($case -eq 'mismatch') {
    [IO.File]::WriteAllText("$New\Login\sample", 'fake Login edit')
    [IO.File]::SetLastWriteTimeUtc("$New\Login\sample", [IO.File]::GetLastWriteTimeUtc("$Old\Login\sample"))
  }
}

$cases = @{
  'busy' = 'Exit tgwebk first'
  'ambiguous' = 'Ambiguous source'
  'used' = 'Destination in use'
  'extra' = 'Unrecognized data'
  'external' = 'External junction'
  'locked-file' = 'Copy failed'
  'mismatch' = 'Copy mismatch'
  'timeout' = 'Login unverified'
  'missing' = 'Login unverified'
  'wrong-process' = 'Wrong process'
  'source-change' = 'Source changed'
  'link-back' = 'External junction'
  'exited' = 'Unexpected process'
  'success' = ''
}
foreach ($case in $cases.Keys) {
  $work = Join-Path $Sandbox $case
  $desktopRoot = "$work\desktop"
  $apkRoot = "$work\android"
  $sourcePath = "$desktopRoot\tgwebk-0.2.30-Portable"
  $dest = "$desktopRoot\tgwebk-0.3.1-Portable"
  $bin = "$work\recycled"
  foreach ($folder in $sourcePath,$dest,$bin,$apkRoot,"$desktopRoot\dev-data","$desktopRoot\Login","$sourcePath\Data\Chromium","$sourcePath\Login\Telegram\Local Storage") {
    [void][IO.Directory]::CreateDirectory($folder)
  }
  foreach ($dir in $profileDirs) {
    [void][IO.Directory]::CreateDirectory("$sourcePath\$dir")
    [IO.File]::WriteAllText("$sourcePath\$dir\sample", "fake $dir data")
  }
  $oldZip = "$desktopRoot\tgwebk-0.2.30-x64-Folder-Portable.zip"
  $oldApk = "$apkRoot\tgwebk-0.2.30-Android-debug-signed.apk"
  $newApk = "$apkRoot\tgwebk-0.3.1-Android-debug-signed.apk"
  foreach ($file in $oldZip,$oldApk,$newApk,"$sourcePath\tgwebk.exe","$dest\tgwebk.exe") {
    [IO.File]::WriteAllText($file, 'fixture')
  }
  $target = if ($case -eq 'external') { $bin } else { "$sourcePath\Login\Telegram\Local Storage" }
  [void](New-Item -ItemType Junction -Path "$sourcePath\Data\Chromium\Local Storage" -Target $target)
  if ($case -eq 'ambiguous') { [void][IO.Directory]::CreateDirectory("$desktopRoot\tgwebk-0.3.0-Portable") }
  if ($case -eq 'used') { [void][IO.Directory]::CreateDirectory("$dest\Login") }
  if ($case -eq 'extra') { [IO.File]::WriteAllText("$sourcePath\private.txt",'test') }
  $reason = ''
  try {
    Invoke-LocalUpgrade $desktopRoot $apkRoot '0.3.1'
  } catch {
    $reason = $_.Exception.Message
    if ($reason -ne $cases[$case]) {
      Write-Host "Unexpected failure in $case during $phase"
      Write-Host $_.ScriptStackTrace
      throw
    }
  }
  if ($reason -ne $cases[$case]) { throw "Unexpected outcome $case" }
  if ($case -eq 'success') {
    if ((Get-ChildItem -LiteralPath $bin).Count -ne 3 -or (Test-Path -LiteralPath $sourcePath)) { throw 'Cleanup missed files' }
    if ((Get-Item -LiteralPath "$dest\Data\Chromium\Local Storage").ResolveLinkTarget($true).FullName -ne "$dest\Login\Telegram\Local Storage") { throw 'Stale link' }
    $expected = $dest
  } else {
    if ((Get-ChildItem -LiteralPath $bin -Force) -or !(Test-Path -LiteralPath $oldZip) -or !(Test-Path -LiteralPath $oldApk)) {
      throw "Premature cleanup in $case"
    }
    $expected = $sourcePath
  }
  foreach ($dir in $profileDirs) {
    if ([IO.File]::ReadAllText("$expected\$dir\sample") -cne "fake $dir data") { throw "Profile damaged in $case" }
  }
  foreach ($kept in "$expected\tgwebk.exe",$newApk,"$desktopRoot\Login","$desktopRoot\dev-data") {
    if (!(Test-Path -LiteralPath $kept)) { throw "Missing protected item in $case" }
  }
  Write-Host "PASS $case"
}
