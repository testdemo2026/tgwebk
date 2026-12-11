$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$assetsDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../assets'))
$iconSizes = @(16, 24, 32, 48, 64, 128, 192, 256)
$iconFrames = @()

foreach($size in $iconSizes) {
  $sourceSize = if($size -eq 16) { 16 } elseif($size -eq 32) { 32 } elseif($size -le 192) { 192 } else { 512 }
  $sourcePath = Join-Path $assetsDirectory "icon-$sourceSize.png"
  if($size -eq $sourceSize) {
    $iconFrames += ,([IO.File]::ReadAllBytes($sourcePath))
    continue
  }
  $sourceImage = [Drawing.Image]::FromFile($sourcePath)
  $bitmap = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $stream = [IO.MemoryStream]::new()
  try {
    $graphics.Clear([Drawing.Color]::Transparent)
    $graphics.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceCopy
    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.DrawImage($sourceImage, [Drawing.Rectangle]::new(0, 0, $size, $size))
    $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
    $iconFrames += ,($stream.ToArray())
  } finally {
    $stream.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
    $sourceImage.Dispose()
  }
}

$output = [IO.File]::Create((Join-Path $assetsDirectory 'icon.ico'))
$writer = [IO.BinaryWriter]::new($output)
try {
  $writer.Write([uint16]0)
  $writer.Write([uint16]1)
  $writer.Write([uint16]$iconSizes.Count)
  $offset = 6 + 16 * $iconSizes.Count
  for($i = 0; $i -lt $iconSizes.Count; $i++) {
    $dimension = if($iconSizes[$i] -eq 256) { 0 } else { $iconSizes[$i] }
    $writer.Write([byte]$dimension)
    $writer.Write([byte]$dimension)
    $writer.Write([byte]0)
    $writer.Write([byte]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    $writer.Write([uint32]$iconFrames[$i].Length)
    $writer.Write([uint32]$offset)
    $offset += $iconFrames[$i].Length
  }
  foreach($frame in $iconFrames) { $writer.Write([byte[]]$frame) }
} finally {
  $writer.Dispose()
}
Write-Output "Generated assets/icon.ico ($($iconSizes -join ', ') px)"
