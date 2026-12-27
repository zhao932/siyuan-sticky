# SiYuan Sticky launcher: starts the desktop sticky notes app.
# ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less files as ANSI.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogDir = Join-Path $env:LOCALAPPDATA 'SiYuanSticky'
$LogFile = Join-Path $LogDir 'start.log'
$null = New-Item -ItemType Directory -Force -Path $LogDir

function Write-LauncherLog([string]$Text) {
    try {
        $line = ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Text)
        Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
    } catch { }
}

try {
    $installedDir = 'D:\' + (-join ([char]0x601D, [char]0x6E90, [char]0x4FBF, [char]0x7B7E))
    $installed = Join-Path $installedDir 'SiYuanSticky.exe'
    if (Test-Path -LiteralPath $installed) {
        Write-LauncherLog "installed launch: $installed"
        Start-Process -FilePath $installed -WorkingDirectory (Split-Path -Parent $installed)
        exit 0
    }

    $packaged = Join-Path $Root 'dist'
    if (Test-Path -LiteralPath $packaged) {
        $candidate = Get-ChildItem -LiteralPath $packaged -Recurse -Filter '*.exe' -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -notmatch '^(Uninstall|unins)' } |
            Select-Object -First 1
        if ($candidate) {
            Write-LauncherLog "packaged launch: $($candidate.FullName)"
            Start-Process -FilePath $candidate.FullName -WorkingDirectory $candidate.DirectoryName
            exit 0
        }
    }

    $exe = Join-Path $Root 'node_modules\electron\dist\electron.exe'
    if (Test-Path -LiteralPath $exe) {
        Write-LauncherLog "dev launch: $exe"
        Start-Process -FilePath $exe -ArgumentList ('"' + $Root + '"') -WorkingDirectory $Root
        exit 0
    }

    $portable = Get-ChildItem -LiteralPath $Root -Filter '*.exe' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notin @('Uninstall.exe', 'unins000.exe') } |
        Select-Object -First 1
    if ($portable) {
        Write-LauncherLog "portable launch: $($portable.FullName)"
        Start-Process -FilePath $portable.FullName -WorkingDirectory $Root
        exit 0
    }

    throw 'Electron runtime not found. Run "npm install" in this folder first.'
} catch {
    Write-LauncherLog ('ERROR ' + $_.Exception.Message)
    Add-Type -AssemblyName PresentationFramework -ErrorAction SilentlyContinue
    [System.Windows.MessageBox]::Show(
        ("SiYuan Sticky could not start.`n`n" + $_.Exception.Message + "`n`nLog: " + $LogFile),
        'SiYuan Sticky',
        [System.Windows.MessageBoxButton]::OK,
        [System.Windows.MessageBoxImage]::Error
    ) | Out-Null
    exit 1
}
