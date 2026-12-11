param([switch]$Zip)
$ErrorActionPreference = 'Stop'
$desktopRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$releaseRoot = Join-Path $desktopRoot 'release'
$version = (Get-Content (Join-Path $desktopRoot 'package.json') -Raw | ConvertFrom-Json).version
$folder = Join-Path $releaseRoot "TWeb-Desktop-$version-Portable"
# Never stage user data from an earlier run. A pre-existing distribution folder is kept intact.
if(Test-Path -LiteralPath $folder) { throw "Output folder already exists: $folder. Move it aside before rebuilding." }
New-Item -ItemType Directory -Path $folder | Out-Null
Copy-Item -LiteralPath (Join-Path $releaseRoot 'win-unpacked') -Destination (Join-Path $folder 'app') -Recurse
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$launcherIcon = Join-Path $desktopRoot 'assets/icon.ico'
$launcherOutput = Join-Path $folder 'TWeb Desktop.exe'
$launcherSource = Join-Path $desktopRoot 'launcher.cs'
& $compiler /nologo /target:winexe /platform:x64 /reference:System.Windows.Forms.dll "/win32icon:$launcherIcon" "/out:$launcherOutput" $launcherSource
if($LASTEXITCODE -ne 0) { throw 'Failed to compile portable launcher' }
Copy-Item -LiteralPath (Join-Path $desktopRoot 'PORTABLE.txt') -Destination $folder
if($Zip) {
  $archive = Join-Path $releaseRoot "TWeb-Desktop-$version-x64-Folder-Portable.zip"
  Compress-Archive -LiteralPath $folder -DestinationPath $archive -CompressionLevel Optimal -Force
  Write-Output "ZIP: $archive"
}
Write-Output "Portable folder: $folder"
