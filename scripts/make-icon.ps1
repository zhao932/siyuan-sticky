# Build the app icon (PNG + multi-size ICO + tray PNG) with System.Drawing.
# Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $Here
$Assets = Join-Path $Root 'assets'
New-Item -ItemType Directory -Force -Path $Assets | Out-Null

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

function New-Canvas([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    return @($bmp, $g)
}

function Draw-Icon([int]$size) {
    $canvas = New-Canvas $size
    $bmp = $canvas[0]; $g = $canvas[1]
    $s = $size / 256.0
    $g.ScaleTransform($s, $s)

    # background
    $bgPath = New-RoundedPath 6 6 244 244 58
    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF(26, 12)),
        (New-Object System.Drawing.PointF(232, 248)),
        [System.Drawing.Color]::FromArgb(255, 247, 201, 92),
        [System.Drawing.Color]::FromArgb(255, 223, 116, 92))
    $g.FillPath($bgBrush, $bgPath)
    $edge = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(70, 255, 255, 255), 2)
    $g.DrawPath($edge, $bgPath)

    # rotate the note
    $state = $g.Save()
    $g.TranslateTransform(128, 130)
    $g.RotateTransform(-5)
    $g.TranslateTransform(-128, -130)

    # soft shadow
    for ($i = 5; $i -ge 1; $i--) {
        $alpha = [int](10 + (6 - $i) * 5)
        $sp = New-RoundedPath (52 - $i * 0.6) (52 + $i * 2.0) (164 + $i * 1.2) (171 + $i * 1.2) 15
        $sb = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($alpha, 104, 45, 30))
        $g.FillPath($sb, $sp)
        $sp.Dispose(); $sb.Dispose()
    }

    # paper
    $paper = New-Object System.Drawing.Drawing2D.GraphicsPath
    $paper.AddLine(82, 46, 160, 46)
    $paper.AddLine(160, 46, 199, 85)
    $paper.AddLine(199, 85, 199, 202)
    $paper.AddArc(169, 187, 30, 30, 0, 90)
    $paper.AddLine(184, 217, 82, 217)
    $paper.AddArc(67, 187, 30, 30, 90, 90)
    $paper.AddLine(67, 202, 67, 61)
    $paper.AddArc(67, 46, 30, 30, 180, 90)
    $paper.CloseFigure()
    $paperBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF(70, 48)),
        (New-Object System.Drawing.PointF(178, 212)),
        [System.Drawing.Color]::FromArgb(255, 255, 253, 246),
        [System.Drawing.Color]::FromArgb(255, 251, 241, 220))
    $g.FillPath($paperBrush, $paper)

    # folded corner
    $fold = New-Object System.Drawing.Drawing2D.GraphicsPath
    $fold.AddPolygon(@(
        (New-Object System.Drawing.PointF(160, 46)),
        (New-Object System.Drawing.PointF(199, 85)),
        (New-Object System.Drawing.PointF(171, 85)),
        (New-Object System.Drawing.PointF(160, 74))))
    $foldBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF(160, 46)),
        (New-Object System.Drawing.PointF(199, 85)),
        [System.Drawing.Color]::FromArgb(255, 244, 223, 192),
        [System.Drawing.Color]::FromArgb(255, 234, 203, 161))
    $g.FillPath($foldBrush, $fold)
    $foldEdge = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(45, 120, 76, 48), 1.2)
    $g.DrawPath($foldEdge, $fold)

    # ink lines
    $ink = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 62, 58, 50))
    $line1 = New-RoundedPath 80 104 103 11 5.5
    $g.FillPath($ink, $line1)
    $ink2 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(132, 62, 58, 50))
    $line2 = New-RoundedPath 80 127 76 10 5
    $g.FillPath($ink2, $line2)
    $ink3 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(76, 62, 58, 50))
    $line3 = New-RoundedPath 80 154 68 10 5
    $g.FillPath($ink3, $line3)
    $ink4 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(46, 62, 58, 50))
    $line4 = New-RoundedPath 80 178 54 10 5
    $g.FillPath($ink4, $line4)

    # green check
    $checkShadow = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(38, 42, 80, 52))
    $g.FillEllipse($checkShadow, 166, 148, 34, 34)
    $green = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 76, 154, 106))
    $g.FillEllipse($green, 163, 145, 34, 34)
    $checkPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 255, 253, 246), 3.3)
    $checkPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $checkPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $checkPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawLines($checkPen, @(
        (New-Object System.Drawing.PointF(171.5, 162.5)),
        (New-Object System.Drawing.PointF(177.2, 168.2)),
        (New-Object System.Drawing.PointF(188.8, 155.5))))

    $g.Restore($state)

    # little pin highlight
    $pin = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(32, 62, 58, 50))
    $g.FillEllipse($pin, 194, 35, 26, 26)
    $pin2 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(204, 255, 248, 233))
    $g.FillEllipse($pin2, 201.5, 42.5, 11, 11)

    $g.Dispose()
    return $bmp
}

function Save-Resized($src, [int]$size, [string]$path) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    $g.DrawImage($src, 0, 0, $size, $size)
    $g.Dispose()
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}

$icon = Draw-Icon 512
$icon.Save((Join-Path $Assets 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)

# tray icon: same art, transparent margin looks fine at 16/32
Save-Resized $icon 64 (Join-Path $Assets 'tray@2x.png')
Save-Resized $icon 32 (Join-Path $Assets 'tray.png')

# multi-size ICO (PNG frames)
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = @()
foreach ($sz in $sizes) {
    $tmp = Join-Path $env:TEMP ("sticky_icon_" + $sz + ".png")
    Save-Resized $icon $sz $tmp
    $frames += [System.IO.File]::ReadAllBytes($tmp)
    Remove-Item -LiteralPath $tmp -Force
}
$icoPath = Join-Path $Assets 'icon.ico'
$fs = [System.IO.File]::Open($icoPath, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]
    $dim = if ($sz -ge 256) { 0 } else { $sz }
    $bw.Write([Byte]$dim); $bw.Write([Byte]$dim)
    $bw.Write([Byte]0); $bw.Write([Byte]0)
    $bw.Write([UInt16]1); $bw.Write([UInt16]32)
    $bw.Write([UInt32]$frames[$i].Length)
    $bw.Write([UInt32]$offset)
    $offset += $frames[$i].Length
}
foreach ($f in $frames) { $bw.Write($f) }
$bw.Close(); $fs.Close()

$icon.Dispose()
Write-Output ("icon.png  " + (Get-Item (Join-Path $Assets 'icon.png')).Length + " bytes")
Write-Output ("icon.ico  " + (Get-Item $icoPath).Length + " bytes")
Write-Output ("tray.png  " + (Get-Item (Join-Path $Assets 'tray.png')).Length + " bytes")
