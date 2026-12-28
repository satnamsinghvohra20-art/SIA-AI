param([switch]$NoLaunch)

$ErrorActionPreference = "Stop"

if (-not $env:LOCALAPPDATA -or -not $env:TEMP) {
  throw "This installer needs a signed-in Windows user with LOCALAPPDATA and TEMP set."
}

$hostedSiaUrl = "https://sia-production-b745073e.up.railway.app"
$siaDataDirectory = Join-Path $env:LOCALAPPDATA "SIA"
$installDirectory = Join-Path $siaDataDirectory "SIA-AI"
$systemTempDirectory = [IO.Path]::GetFullPath($env:TEMP).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
$temporaryDirectory = [IO.Path]::GetFullPath((Join-Path $systemTempDirectory ("sia-second-pc-" + [guid]::NewGuid().ToString("N"))))
$archivePath = Join-Path $temporaryDirectory "SIA-AI-main.zip"
$archiveUrl = "https://github.com/satnamsinghvohra20-art/SIA-AI/archive/refs/heads/main.zip"

if (-not $temporaryDirectory.StartsWith($systemTempDirectory, [StringComparison]::OrdinalIgnoreCase)) {
  throw "The temporary download path is outside the Windows temporary folder."
}

$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
  throw "Node.js 22.15.0 or newer is required. Install it from https://nodejs.org/en/download, open a new PowerShell window, and run this installer again."
}

$nodeVersionText = (& $nodeCommand.Source --version).Trim()
try {
  $nodeVersion = [version]($nodeVersionText -replace "^v", "")
} catch {
  throw "Could not read the installed Node.js version: $nodeVersionText"
}
if ($nodeVersion -lt [version]"22.15.0") {
  throw "Node.js $nodeVersionText is too old. Install Node.js 22.15.0 or newer from https://nodejs.org/en/download and run this installer again."
}

$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCommand) {
  throw "npm was not found beside Node.js. Repair the Node.js installation, open a new PowerShell window, and run this installer again."
}
if (Test-Path -LiteralPath $installDirectory) {
  throw "SIA files already exist at $installDirectory. This installer will not overwrite them. Open that folder and run npm ci --omit=dev to repair its dependencies."
}

New-Item -ItemType Directory -Path $siaDataDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $temporaryDirectory -Force | Out-Null
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Write-Output "Downloading SIA from the official GitHub repository..."
  Invoke-WebRequest -Uri $archiveUrl -OutFile $archivePath -UseBasicParsing
  Expand-Archive -LiteralPath $archivePath -DestinationPath $temporaryDirectory

  $sourceDirectory = Join-Path $temporaryDirectory "SIA-AI-main"
  if (-not (Test-Path -LiteralPath (Join-Path $sourceDirectory "package.json")) -or
      -not (Test-Path -LiteralPath (Join-Path $sourceDirectory "desktop-companion\agent.js"))) {
    throw "The downloaded archive did not contain the expected SIA files. No SIA installation was created."
  }

  Push-Location -LiteralPath $sourceDirectory
  try {
    Write-Output "Installing SIA Desktop Companion dependencies..."
    & $npmCommand.Source ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {
      throw "Dependency installation failed with exit code $LASTEXITCODE. Check your connection and run the installer again."
    }
    & $nodeCommand.Source -e "require('ws');require('./desktop-companion/actionPolicy');require('./scripts/desktopCompanionNodeArgs')"
    if ($LASTEXITCODE -ne 0) { throw "The Desktop Companion dependency check failed." }
  } finally {
    Pop-Location
  }
  if (Test-Path -LiteralPath $installDirectory) { throw "Another SIA installation already exists at $installDirectory." }
  Move-Item -LiteralPath $sourceDirectory -Destination $installDirectory -ErrorAction Stop
} finally {
  if (Test-Path -LiteralPath $temporaryDirectory) {
    Remove-Item -LiteralPath $temporaryDirectory -Recurse -Force
  }
}

Write-Output "SIA is installed at: $installDirectory"
Write-Output "In Device Control, choose Pair this PC or Pair another PC. Run the one-time command in PowerShell from the install folder."
Write-Output "After pairing, the companion automatically adds itself to Windows Startup. For an auto-start error, run scripts\installDesktopCompanionStartup.ps1 in that folder."
if ($NoLaunch) { return }
Write-Output "Opening the hosted SIA sign-in page and a PowerShell window in the install folder."

$escapedInstallDirectory = $installDirectory.Replace("'", "''")
Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-Command", "Set-Location -LiteralPath '$escapedInstallDirectory'")
Start-Process -FilePath $hostedSiaUrl
