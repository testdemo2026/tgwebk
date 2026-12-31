param([switch]$Zip)
$ErrorActionPreference = 'Stop'
$desktopRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$releaseRoot = Join-Path $desktopRoot 'release'
$version = (Get-Content (Join-Path $desktopRoot 'package.json') -Raw | ConvertFrom-Json).version
$folder = Join-Path $releaseRoot "tgwebk-$version-Portable"
# Never stage user data from an earlier run. A pre-existing distribution folder is kept intact.
if(Test-Path -LiteralPath $folder) { throw "Output folder already exists: $folder. Move it aside before rebuilding." }
# The Electron executable is the entry point. Copy only the clean runtime.
$runtime = Join-Path $releaseRoot 'win-unpacked'
foreach($private in 'Login','Data','Cache','Downloads','Transfers','Logs','TWeb Desktop Data') {
  if(Test-Path -LiteralPath (Join-Path $runtime $private)) { throw 'Refusing to ship a used runtime' }
}
Copy-Item -LiteralPath $runtime -Destination $folder -Recurse -Exclude 'default_app.asar','version','*.log','*.dmp','*.map'
Move-Item -LiteralPath (Join-Path $folder 'LICENSE.electron.txt') -Destination (Join-Path $folder 'resources/LICENSE.electron')
Move-Item -LiteralPath (Join-Path $folder 'LICENSES.chromium.html') -Destination (Join-Path $folder 'resources/LICENSES.chromium.html')
node (Join-Path $desktopRoot '../scripts/package-notices.cjs') (Join-Path $folder 'resources')
if($LASTEXITCODE -ne 0) { throw 'Could not package license notices' }
$toolsBinRoot = Join-Path $folder 'resources\tools\yt-dlp'
$allowedToolsExe = @('yt-dlp.exe', 'ffmpeg.exe', 'ffprobe.exe', 'deno.exe')
$executables = @(Get-ChildItem -LiteralPath $folder -Recurse -File -Filter '*.exe')
$unexpectedExe = @($executables | Where-Object {
  $_.FullName -ne (Join-Path $folder 'tgwebk.exe') -and -not (
    $_.DirectoryName -eq $toolsBinRoot -and $allowedToolsExe -contains $_.Name
  )
})
if(-not (Test-Path -LiteralPath (Join-Path $folder 'tgwebk.exe')) -or $unexpectedExe.Count -gt 0) {
  throw "Unexpected executable layout: $($unexpectedExe.FullName -join ', ')"
}
foreach($reqExe in $allowedToolsExe) {
  if(-not (Test-Path -LiteralPath (Join-Path $toolsBinRoot $reqExe))) {
    throw "Missing bundled yt-dlp dependency: $reqExe"
  }
}
if($Zip) {
  $archive = Join-Path $releaseRoot "tgwebk-$version-x64-Folder-Portable.zip"
  Compress-Archive -LiteralPath $folder -DestinationPath $archive -CompressionLevel Optimal -Force
  & (Join-Path $PSScriptRoot 'verify-package.ps1') -Archive $archive -Version $version
  $hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  [IO.File]::WriteAllText("$archive.sha256", "$hash  $([IO.Path]::GetFileName($archive))" + [char]10)
  Write-Output "ZIP: $archive"
}
Write-Output "Portable folder: $folder"
