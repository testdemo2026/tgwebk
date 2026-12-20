param([switch]$Zip)
$ErrorActionPreference = 'Stop'
$desktopRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$releaseRoot = Join-Path $desktopRoot 'release'
$version = (Get-Content (Join-Path $desktopRoot 'package.json') -Raw | ConvertFrom-Json).version
$folder = Join-Path $releaseRoot "tgwebk-$version-Portable"
# Never stage user data from an earlier run. A pre-existing distribution folder is kept intact.
if(Test-Path -LiteralPath $folder) { throw "Output folder already exists: $folder. Move it aside before rebuilding." }
New-Item -ItemType Directory -Path $folder | Out-Null
# Our local Electron distribution still includes its sample app and build marker.
Copy-Item -LiteralPath (Join-Path $releaseRoot 'win-unpacked') -Destination (Join-Path $folder 'app') -Recurse -Exclude 'default_app.asar','version','*.log','*.dmp','*.map'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$launcherIcon = Join-Path $desktopRoot 'assets/icon.ico'
$launcherOutput = Join-Path $folder 'tgwebk.exe'
$launcherSource = Join-Path $desktopRoot 'launcher.cs'
$metadata = Join-Path $releaseRoot 'launcher-version.cs'
@"
[assembly: System.Reflection.AssemblyProduct("tgwebk")]
[assembly: System.Reflection.AssemblyTitle("tgwebk")]
[assembly: System.Reflection.AssemblyVersion("$version.0")]
[assembly: System.Reflection.AssemblyFileVersion("$version.0")]
"@ | Set-Content -LiteralPath $metadata -Encoding UTF8
& $compiler /nologo /target:winexe /platform:x64 /reference:System.Windows.Forms.dll "/win32icon:$launcherIcon" "/out:$launcherOutput" $launcherSource $metadata
Remove-Item -LiteralPath $metadata
if($LASTEXITCODE -ne 0) { throw 'Failed to compile portable launcher' }
Copy-Item -LiteralPath (Join-Path $desktopRoot 'PORTABLE.txt') -Destination $folder
if($Zip) {
  $archive = Join-Path $releaseRoot "tgwebk-$version-x64-Folder-Portable.zip"
  Compress-Archive -LiteralPath $folder -DestinationPath $archive -CompressionLevel Optimal -Force
  Write-Output "ZIP: $archive"
}
Write-Output "Portable folder: $folder"
