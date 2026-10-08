# Regenerates the Flux app icon source at src-tauri/icons/flux-source.png.
# Run this, then `npm run tauri icon src-tauri/icons/flux-source.png` to rebuild
# the platform icon set. Uses System.Drawing so it needs no external tooling.
#
# Signal noir's app icon (DESIGN.md › Shapes › The Mark): a Flux-magenta tile
# cut at 45° top-right and bottom-left (14 of 64 units), with the circuit-trace
# F drawn in void — current enters at the foot, branches once, leaves at the top.
# Drawn on the mark's own 64-unit grid and scaled, so the geometry is the spec's.

Add-Type -AssemblyName System.Drawing

$size = 512
$u = $size / 64
$out = Join-Path $PSScriptRoot '..\src-tauri\icons\flux-source.png'

$bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)

function P([single]$x, [single]$y) { New-Object System.Drawing.PointF(($x * $u), ($y * $u)) }

$magenta = [System.Drawing.Color]::FromArgb(255, 0xFF, 0x2E, 0x88)
$void = [System.Drawing.Color]::FromArgb(255, 0x08, 0x08, 0x0D)

# The tile: M0 0 H50 L64 14 V64 H14 L0 50 Z
$tile = [System.Drawing.PointF[]]@((P 0 0), (P 50 0), (P 64 14), (P 64 64), (P 14 64), (P 0 50))
$g.FillPolygon((New-Object System.Drawing.SolidBrush($magenta)), $tile)

# The trace: stem with a 45° jog into the top arm, and the branch.
$pen = New-Object System.Drawing.Pen($void, (6 * $u))
$pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Miter
$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Flat
$pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Flat
$g.DrawLines($pen, [System.Drawing.PointF[]]@((P 20 52), (P 20 21), (P 27 14), (P 46 14)))
$g.DrawLines($pen, [System.Drawing.PointF[]]@((P 20 34), (P 31 34), (P 36 29)))

# The exit node, filled, at the end of the top arm.
$g.FillEllipse((New-Object System.Drawing.SolidBrush($void)), (43 * $u), (10 * $u), (8 * $u), (8 * $u))

$pen.Dispose()
$g.Dispose()
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "wrote $out"
