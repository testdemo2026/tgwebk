param(
  [Parameter(Mandatory)][string]$Archive,
  [Parameter(Mandatory)][string]$Version,
  [string]$CompareFolder
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($Archive)
$temp = [IO.Path]::GetTempFileName()
try {
  $root = "tgwebk-$Version-Portable/"
  $names = @{}
  foreach($entry in $zip.Entries) {
    $name = $entry.FullName.Replace('\','/')
    if(!$name.StartsWith($root, [StringComparison]::Ordinal)) { throw "Unexpected root in ZIP: $name" }
    $path = $name.Substring($root.Length)
    if(!$path) { continue }
    if($names.ContainsKey($path) -or $path -match '(^|/)(\.{1,2}|Login|Data|Cache|Transfers|Downloads|Logs|dev-data|TWeb Desktop Data|__desktop_regression__|\.env[^/]*)(/|$)|\.(log|dmp|map|session|sqlite.*|pfx|p12|key|pem|jks|keystore)$|:|^/') {
      throw 'Rebuild from a clean runtime. Unsafe or duplicate ZIP entry'
    }
    $names[$path] = $entry
  }
  foreach($required in 'tgwebk.exe','resources/app.asar','resources/LICENSE.electron','resources/LICENSES.chromium.html','resources/LICENSE.tweb','resources/THIRD_PARTY_NOTICES.txt') {
    if(!$names[$required].Length) { throw "Missing ZIP entry: $required" }
  }
  [IO.Compression.ZipFileExtensions]::ExtractToFile($names['resources/app.asar'], $temp, $true)
  node (Join-Path $PSScriptRoot 'verify-asar.cjs') $temp $Version
  if($LASTEXITCODE -ne 0) { throw 'Invalid app.asar in release ZIP' }
  if ($CompareFolder) {
    $files = 0
    foreach ($item in Get-ChildItem -LiteralPath $CompareFolder -Force -Recurse) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected runtime link' }
      if ($item.PSIsContainer) { continue }
      $relative = [IO.Path]::GetRelativePath($CompareFolder, $item.FullName).Replace('\','/')
      $entry = $names[$relative]
      if (!$entry -or $item.Length -ne $entry.Length) { throw 'Runtime mismatch' }
      $stream = $entry.Open()
      try {
        if ((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath $item.FullName).Hash) {
          throw 'Runtime digest mismatch'
        }
      } finally { $stream.Dispose() }
      $files++
    }
    if ($files -ne @($zip.Entries | Where-Object Name).Count) { throw 'Incomplete runtime' }
  }
} finally {
  $zip.Dispose()
  Remove-Item -LiteralPath $temp -Force
}
