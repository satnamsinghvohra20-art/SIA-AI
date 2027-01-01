# Install from a trusted SIA checkout in the Windows account that will decrypt the backups.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $BackupRoot
)
$ErrorActionPreference = 'Stop'
$taskName = 'SIA Daily Encrypted Memory Backup'
$repo = Split-Path -Parent $PSScriptRoot
$config = Join-Path $repo '.env'
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$user = [Security.Principal.WindowsIdentity]::GetCurrent()
$root = Get-Item -LiteralPath $BackupRoot
if (!$root.PSIsContainer -or $root.LinkType -or !(Test-Path -LiteralPath $config -PathType Leaf)) {
    throw 'Use an existing private directory and configure the local SIA .env file first.'
}
$allowed = @($user.User.Value, 'S-1-5-18', 'S-1-5-32-544')
$acl = Get-Acl -LiteralPath $root.FullName
$grants = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $user.User -or
    @($grants | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allowed }).Count) {
    throw 'Choose a private backup folder owned by this user with no inherited or unrelated access.'
}
if (Get-ScheduledTask | Where-Object { $_.TaskName -eq $taskName }) {
    throw 'The SIA backup task already exists. Review it in Task Scheduler before replacing it.'
}
$dest = Join-Path $root.FullName 'Automatic'
$runner = Join-Path $root.FullName 'BackupRunner'
if (Test-Path -LiteralPath $runner) { throw 'BackupRunner already exists. Review before installing.' }
if (Test-Path -LiteralPath $dest) {
    $folder = Get-Item -LiteralPath $dest
    if (!$folder.PSIsContainer -or $folder.LinkType) { throw 'Unsafe output directory.' }
    $destAcl = (Get-Acl -LiteralPath $dest).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (@($destAcl | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allowed }).Count) {
        throw 'The automatic backup folder needs private access.'
    }
} else { New-Item -ItemType Directory -Path $dest | Out-Null }

# Pin the runner to the reviewed local files. No environment file, chat data or credentials are copied.
$files = @(
    'scripts\dailyMemoryBackup.js', 'scripts\memorySnapshot.js', 'scripts\windowsBackupHost.js',
    'server\memoryImport.js', 'server\memoryPersistence.js', 'server\conversationIndex.js',
    'server\dataDirectory.js', 'server\structuredLogger.js',
    'node_modules\@neondatabase\serverless\index.js', 'node_modules\@neondatabase\serverless\package.json',
    'node_modules\@neondatabase\serverless\LICENSE',
    'node_modules\dotenv\package.json', 'node_modules\dotenv\lib\main.js', 'node_modules\dotenv\LICENSE'
)
foreach ($name in $files) {
    $source = Join-Path $repo $name
    $target = Join-Path $runner $name
    New-Item -Path (Split-Path -Parent $target) -ItemType Directory -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $target
    if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
        throw 'Backup utility verification failed.'
    }
}
Push-Location -LiteralPath $runner
try {
    & $node -e "require('./scripts/dailyMemoryBackup')"
    if ($LASTEXITCODE) { throw 'Backup utility setup is incomplete.' }
} finally { Pop-Location }

$hostProgram = Join-Path $env:SystemRoot 'System32\wscript.exe'
$launcher = Join-Path $runner 'scripts\windowsBackupHost.js'
$arguments = '"{0}" "{1}" "{2}"' -f $launcher, $node, $config
$action = New-ScheduledTaskAction -Execute $hostProgram -Argument $arguments -WorkingDirectory $runner
$triggers = @(
    New-ScheduledTaskTrigger -Daily -At '09:00'
    New-ScheduledTaskTrigger -AtLogOn -User $user.Name
)
$principal = New-ScheduledTaskPrincipal -UserId $user.Name -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName $taskName -Trigger $triggers -Action $action -Principal $principal -Settings $settings -Description 'Read SIA memory once per day, verify Windows encryption and keep 30 daily backups on this PC.' | Select-Object TaskName, State
