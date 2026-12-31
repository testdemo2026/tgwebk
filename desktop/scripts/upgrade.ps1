#Requires -Version 7.2
# Called only after checking the published assets. No path overrides or force mode.
$ErrorActionPreference = 'Stop'
$profileDirs = 'Login','Data','Transfers','Downloads','Cache','Logs'

function Assert-LocalItem([string]$Path, [bool]$Directory) {
  $item = Get-Item -Force -LiteralPath $Path
  if ($item.PSIsContainer -ne $Directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $item.FullName -ne $Path -or (Resolve-Path -LiteralPath $Path).Path -ne $Path) { throw 'Unsafe path' }
}

function Get-ProfileInventory($Root, [switch]$VerifyContents) {
  $entries = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $links = @{}
  $files = @{}
  foreach ($dir in $profileDirs) {
    $path = Join-Path $Root $dir
    Assert-LocalItem $path $true
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push([IO.DirectoryInfo]::new($path))
    $files[$dir] = 0
    while ($pending.Count) {
      foreach ($item in $pending.Pop().EnumerateFileSystemInfos()) {
        $name = [IO.Path]::GetRelativePath($Root, $item.FullName)
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
          if ($item.LinkType -ne 'Junction' -or $name -notlike 'Data\Chromium\*') { throw 'Unexpected link' }
          $target = $item.ResolveLinkTarget($false).FullName
          $relative = [IO.Path]::GetRelativePath($Root, $target)
          if ($relative -notmatch '^Cache\\Chromium\\[^\\]+$' -and
              !($relative -eq 'Login\Telegram\Local Storage' -and $name -eq 'Data\Chromium\Local Storage')) {
            throw 'External junction'
          }
          Assert-LocalItem $target $true
          $links[$name] = $relative
          [void]$entries.Add("J:$name|$relative")
        } elseif ($item -is [IO.DirectoryInfo]) {
          $pending.Push($item)
          [void]$entries.Add("D:$name")
        } else {
          $files[$dir]++
          # Compare opaque bytes while offline only. Never log or persist profile hashes.
          $digest = if ($VerifyContents) { (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash }
          [void]$entries.Add("F:$name|$($item.Length)|$($item.LastWriteTimeUtc.Ticks)|$digest")
        }
      }
    }
  }
  if (!$files.Login -or !$files.Data -or $links['Data\Chromium\Local Storage'] -ne 'Login\Telegram\Local Storage') {
    throw 'Missing profile'
  }
  return @{ Entries = $entries; Links = $links }
}

function Assert-Offline {
  if (Get-Process -Name tgwebk -ErrorAction SilentlyContinue) { throw 'Exit tgwebk first' }
}

function Assert-OldLayout($Old, $New, $Runtime) {
  Assert-LocalItem $Old $true
  Assert-LocalItem "$Old\tgwebk.exe" $false
  $allowed = $Runtime + $profileDirs + 'debug.log'
  foreach ($item in Get-ChildItem -LiteralPath $Old -Force) {
    if ($item.Name -notin $allowed -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unrecognized data' }
    if (!$item.PSIsContainer -or $item.Name -in $profileDirs) { continue }
    if ($item.Name -notin 'locales','resources') { throw 'Unrecognized data' }
    foreach ($child in Get-ChildItem -LiteralPath $item.FullName -Force -Recurse) {
      $relative = [IO.Path]::GetRelativePath($Old, $child.FullName)
      if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !(Test-Path -LiteralPath (Join-Path $New $relative))) {
        throw 'Unrecognized data'
      }
    }
  }
}

function Request-PortableExit($Old) {
  $running = @(Get-Process -Name tgwebk -ErrorAction SilentlyContinue)
  if (!$running.Count) { return }
  if ($running | Where-Object { $_.Path -ne "$Old\tgwebk.exe" }) { throw 'Different client running' }
  foreach ($process in $running) {
    if ($process.MainWindowHandle -ne 0) { [void]$process.CloseMainWindow() }
  }
  # Respect the application's exit confirmation and allow time for profile flush.
  foreach ($process in $running) {
    if (!$process.WaitForExit(30000)) { throw 'Old process still running' }
  }
}

function Copy-PortableProfile($Old, $New, $Source) {
  foreach ($dir in $profileDirs) {
    Assert-Offline
    $target = Join-Path $New $dir
    [void](New-Item -ItemType Directory -Path $target)
    & "$env:SystemRoot\System32\robocopy.exe" (Join-Path $Old $dir) $target /E /COPY:DAT /DCOPY:DAT /XJ /SL /R:1 /W:1 /MT:8 /NFL /NDL /NJH /NJS /NP *> $null
    if ($LASTEXITCODE -gt 1) { throw 'Copy failed' }
  }
  foreach ($name in $Source.Links.Keys) {
    $dest = Join-Path $New $Source.Links[$name]
    Assert-LocalItem $dest $true
    [void](New-Item -ItemType Junction -Path (Join-Path $New $name) -Target $dest)
  }
}

function Assert-Client($Client, $New) {
  if ($Client.HasExited -or $Client.Path -ne "$New\tgwebk.exe" -or
      (Get-Process -Name tgwebk | Where-Object { $_.Path -ne "$New\tgwebk.exe" })) { throw 'Unexpected process' }
}

function Start-VerifiedClient($New) {
  $nonce = [guid]::NewGuid().ToString('N')
  $receipt = Join-Path $New ".upgrade-$nonce"
  if (Test-Path -LiteralPath $receipt) { throw 'Unexpected receipt' }
  $client = Start-Process -FilePath "$New\tgwebk.exe" -WorkingDirectory $New -ArgumentList "--verify-upgrade=$nonce" -PassThru
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 1
    Assert-Client $client $New
    if (Test-Path -LiteralPath $receipt) {
      Assert-LocalItem $receipt $false
      if ([IO.File]::ReadAllText($receipt) -cne [string]$client.Id) { throw 'Wrong process' }
      Remove-Item -LiteralPath $receipt
      return $client
    }
  }
  throw 'Login unverified'
}

function Move-ReleaseToRecycleBin($Root, $Item) {
  if ($Item.DirectoryName -and !$Item.PSIsContainer) { $parent = $Item.DirectoryName }
  else { $parent = $Item.Parent.FullName }
  if ($parent -ne $Root -or $Item.FullName -ne (Join-Path $Root $Item.Name)) { throw 'Unexpected parent' }
  Assert-LocalItem $Root $true
  Assert-LocalItem $Item.FullName $Item.PSIsContainer
  if ($Item.PSIsContainer) {
    if ($Item.Name -notmatch '^tgwebk-\d+\.\d+\.\d+-Portable$') { throw 'Unexpected directory' }
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($Item.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException')
  } else {
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($Item.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException')
  }
}

function Invoke-LocalUpgrade($Desktop, $Android, [version]$Version) {
  Assert-LocalItem $Desktop $true
  Assert-LocalItem $Android $true
  $new = Join-Path $Desktop "tgwebk-$Version-Portable"
  Assert-LocalItem $new $true
  $older = @(Get-ChildItem -LiteralPath $Desktop -Force -Directory | Where-Object {
    $_.Name -match '^tgwebk-(\d+\.\d+\.\d+)-Portable$' -and [version]$Matches[1] -lt $Version
  })
  if ($older.Count -gt 1) { throw 'Ambiguous source' }
  if ($older.Count) {
    $old = $older[0].FullName
    $runtime = @(Get-ChildItem -LiteralPath $new -Force -Name)
    if ($runtime | Where-Object { $_ -in $profileDirs }) { throw 'Destination in use' }
    Assert-OldLayout $old $new $runtime
    $script:phase = 'waiting for old client to exit'
    Request-PortableExit $old
    Assert-Offline
    $script:phase = 'offline profile copy'
    $source = Get-ProfileInventory $old -VerifyContents
    Copy-PortableProfile $old $new $source
    $script:phase = 'offline comparison'
    foreach ($folder in $new, $old) {
      if (!$source.Entries.SetEquals((Get-ProfileInventory $folder -VerifyContents).Entries)) { throw 'Copy mismatch' }
    }
    Assert-Offline
    $script:phase = 'login verification'
    $client = Start-VerifiedClient $new
    if (!$client) { throw 'Missing login receipt' }
    $script:phase = 'final profile checks'
    $active = Get-ProfileInventory $new
    foreach ($name in $source.Links.Keys) {
      if ($source.Links[$name] -ne $active.Links[$name]) { throw 'Link changed' }
    }
    if (!$source.Entries.SetEquals((Get-ProfileInventory $old -VerifyContents).Entries)) { throw 'Source changed' }
    Assert-OldLayout $old $new $runtime
    Assert-Client $client $new
    $script:phase = 'recycling verified old installation'
    Move-ReleaseToRecycleBin $Desktop $older[0]
    [void](Get-ProfileInventory $new)
    Write-Host 'Verified restored desktop login and retired old installation.'
  }
  $script:phase = 'old release artifacts'
  foreach ($root in $Desktop, $Android) {
    $suffix = if ($root -eq $Desktop) { 'x64-Folder-Portable.zip' } else { 'Android-debug-signed.apk' }
    $pattern = '^tgwebk-(\d+\.\d+\.\d+)-' + [regex]::Escape($suffix) + '(\.sha256)?$'
    foreach ($file in Get-ChildItem -LiteralPath $root -Force -File) {
      if ($file.Name -match $pattern -and [version]$Matches[1] -lt $Version) {
        Move-ReleaseToRecycleBin $root $file
      }
    }
  }
  Write-Host 'Local archives checked.'
}
