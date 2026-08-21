# Regenerates the Flux app icon source at src-tauri/icons/flux-source.png.
# Run this, then `npm run tauri icon src-tauri/icons/flux-source.png` to rebuild
# the platform icon set. Uses System.Drawing so it needs no external tooling.
#
# The mark is the accent gradient from src/theme.css (--accent -> --accent-strong)
# behind a geometric "F" drawn as three rectangles, so no font has to be present.

Add-Type -AssemblyName System.Drawing

$size = 512
$out = Join-Path $PSScriptRoot '..\src-tauri\icons\flux-source.png'

$bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)

function New-RoundedPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

# Squircle-ish tile with the accent gradient running corner to corner.
$tile = New-RoundedPath 0 0 $size $size 112
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point(0, 0)),
    (New-Object System.Drawing.Point($size, $size)),
    [System.Drawing.Color]::FromArgb(255, 0xFB, 0xBF, 0x24),
    [System.Drawing.Color]::FromArgb(255, 0xD9, 0x77, 0x06))
$g.FillPath($brush, $tile)

# The "F": stem, top arm, middle arm. Bounding box is centred on the canvas.
$white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 255, 255))
foreach ($r in @(@(168, 128, 56, 256), @(168, 128, 176, 56), @(168, 226, 140, 52))) {
    $p = New-RoundedPath $r[0] $r[1] $r[2] $r[3] 10
    $g.FillPath($white, $p)
    $p.Dispose()
}

$g.Dispose()
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "wrote $out"
