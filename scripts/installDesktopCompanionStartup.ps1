$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $PSScriptRoot "startDesktopCompanion.js"
$node = (Get-Command node.exe -ErrorAction Stop).Source
$startupDirectory = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
$shortcutPath = Join-Path $startupDirectory "SIA Desktop Companion.lnk"

if (-not (Test-Path -LiteralPath $launcher)) {
  throw "SIA Desktop Companion launcher was not found."
}

New-Item -ItemType Directory -Path $startupDirectory -Force | Out-Null
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $node
$shortcut.Arguments = "`"--use-system-ca`" `"$launcher`""
$shortcut.WorkingDirectory = $repoRoot
$shortcut.WindowStyle = 7
$shortcut.Description = "Reconnect the paired SIA Desktop Companion after Windows sign-in."
$shortcut.Save()

if (-not (Test-Path -LiteralPath $shortcutPath)) {
  throw "Windows did not create the SIA Desktop Companion startup shortcut."
}

Write-Output "SIA Desktop Companion will start after this Windows user signs in."
