Add-Type -AssemblyName System.Drawing
$logoPath = "C:\Users\PEACE MAKER\Desktop\All For One\All For One\UniBot-Android\www\logo.jpg"
$src = [System.Drawing.Image]::FromFile($logoPath)

$configs = @(
    @{ Folder = "mipmap-mdpi"; Size = 48 },
    @{ Folder = "mipmap-hdpi"; Size = 72 },
    @{ Folder = "mipmap-xhdpi"; Size = 96 },
    @{ Folder = "mipmap-xxhdpi"; Size = 144 },
    @{ Folder = "mipmap-xxxhdpi"; Size = 192 }
)

foreach ($cfg in $configs) {
    $size = $cfg.Size
    $destFolder = "C:\Users\PEACE MAKER\Desktop\All For One\All For One\UniBot-Android\android\app\src\main\res\" + $cfg.Folder

    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.DrawImage($src, 0, 0, $size, $size)

    $icPath = Join-Path $destFolder "ic_launcher.png"
    $icRoundPath = Join-Path $destFolder "ic_launcher_round.png"
    $icForeground = Join-Path $destFolder "ic_launcher_foreground.png"

    $bmp.Save($icPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Save($icRoundPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Save($icForeground, [System.Drawing.Imaging.ImageFormat]::Png)

    $g.Dispose()
    $bmp.Dispose()
}

$splashBmp = New-Object System.Drawing.Bitmap 1080, 1920
$sg = [System.Drawing.Graphics]::FromImage($splashBmp)
$sg.Clear([System.Drawing.Color]::FromArgb(15, 23, 42))
$logoSize = 400
$sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$sg.DrawImage($src, (1080 - $logoSize)/2, (1920 - $logoSize)/2 - 100, $logoSize, $logoSize)
$splashPath = "C:\Users\PEACE MAKER\Desktop\All For One\All For One\UniBot-Android\android\app\src\main\res\drawable\splash.png"
$splashBmp.Save($splashPath, [System.Drawing.Imaging.ImageFormat]::Png)
$sg.Dispose()
$splashBmp.Dispose()

$src.Dispose()
Write-Output "ALL_ICONS_AND_SPLASH_DONE"
