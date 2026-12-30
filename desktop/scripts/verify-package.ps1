param(
  [Parameter(Mandatory)][string]$Archive,
  [Parameter(Mandatory)][string]$Version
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
    if($names.ContainsKey($path) -or $path -match '(^|/)(\.{1,2}|Login|Data|Cache|Transfers|Downloads|Logs|TWeb Desktop Data|__desktop_regression__|\.env[^/]*)(/|$)|\.(log|dmp|map|session|sqlite)$|:|^/') {
      throw "Rebuild from a clean runtime. Unsafe or duplicate ZIP entry: $path"
    }
    $names[$path] = $entry
  }
  foreach($required in 'tgwebk.exe','resources/app.asar','resources/LICENSE.electron','resources/LICENSES.chromium.html','resources/LICENSE.tweb','resources/THIRD_PARTY_NOTICES.txt') {
    if(!$names[$required].Length) { throw "Missing ZIP entry: $required" }
  }
  [IO.Compression.ZipFileExtensions]::ExtractToFile($names['resources/app.asar'], $temp, $true)
  node (Join-Path $PSScriptRoot 'verify-asar.cjs') $temp $Version
  if($LASTEXITCODE -ne 0) { throw 'Invalid app.asar in release ZIP' }
} finally {
  $zip.Dispose()
  Remove-Item -LiteralPath $temp -Force
}
