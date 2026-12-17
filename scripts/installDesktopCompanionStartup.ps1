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
try {
  if (Test-Path -LiteralPath $shortcutPath) {
    $existing = $shell.CreateShortcut($shortcutPath)
    try {
      $isCurrent = $existing.TargetPath -eq $node -and
        $existing.Arguments.Contains($launcher) -and
        $existing.WorkingDirectory -eq $repoRoot
    } finally {
      [void][Runtime.InteropServices.Marshal]::ReleaseComObject($existing)
    }
    if ($isCurrent) {
      Write-Output "SIA Desktop Companion is already set to reconnect after Windows sign-in."
      return
    }
  }

  $shortcut = $shell.CreateShortcut($shortcutPath)
  try {
    $shortcut.TargetPath = $node
    $shortcut.Arguments = "`"$launcher`""
    $shortcut.WorkingDirectory = $repoRoot
    $shortcut.WindowStyle = 7
    $shortcut.Description = "Reconnect the paired SIA Desktop Companion after Windows sign-in."
    $shortcut.Save()
  } finally {
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut)
  }

  if (-not (Test-Path -LiteralPath $shortcutPath)) {
    throw "Windows did not create the SIA Desktop Companion startup shortcut."
  }

  Write-Output "SIA Desktop Companion will start after this Windows user signs in."
} finally {
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
}
