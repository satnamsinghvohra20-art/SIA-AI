const ACTION_METHODS = Object.freeze({
  play_pause: "TryTogglePlayPauseAsync",
  next: "TrySkipNextAsync",
  previous: "TrySkipPreviousAsync",
  prev: "TrySkipPreviousAsync",
  stop: "TryStopAsync",
});

function buildWindowsMediaScript(action) {
  const method = ACTION_METHODS[String(action || "").toLowerCase().trim()];
  if (!method) throw new Error("Unsupported Windows media action.");

  return `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  function Wait-SiaMediaOperation($operation, [type]$resultType) {
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
      Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } |
      Select-Object -First 1
    if (-not $asTask) { throw 'Windows media async support is unavailable.' }
    $task = $asTask.MakeGenericMethod($resultType).Invoke($null, [object[]]@($operation))
    return $task.GetAwaiter().GetResult()
  }
  $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
  $managerOperation = $managerType::RequestAsync()
  $manager = Wait-SiaMediaOperation $managerOperation $managerType
  $session = $manager.GetCurrentSession()
  if ($null -eq $session) {
    [Console]::Out.Write('{"ok":false,"code":"NO_MEDIA_SESSION"}')
    exit 0
  }
  $before = [string]$session.GetPlaybackInfo().PlaybackStatus
  $operation = $session.${method}()
  $accepted = [bool](Wait-SiaMediaOperation $operation ([type][bool]))
  $after = [string]$session.GetPlaybackInfo().PlaybackStatus
  $verified = $false
  if ($accepted -and '${action}' -eq 'play_pause') {
    $expected = if ($before -eq 'Playing') { 'Paused' } else { 'Playing' }
    $deadline = [DateTime]::UtcNow.AddSeconds(3)
    do {
      $after = [string]$session.GetPlaybackInfo().PlaybackStatus
      if ($after -eq $expected) { $verified = $true; break }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
  }
  $result = @{
    ok = $accepted
    code = if ($accepted) { 'MEDIA_ACTION_ACCEPTED' } else { 'MEDIA_ACTION_REJECTED' }
    action = '${action}'
    appId = [string]$session.SourceAppUserModelId
    before = $before
    after = $after
    verified = $verified
  } | ConvertTo-Json -Compress
  [Console]::Out.Write($result)
} catch {
  $result = @{ ok = $false; code = 'MEDIA_CONTROL_UNAVAILABLE' } | ConvertTo-Json -Compress
  [Console]::Out.Write($result)
}
`;
}

module.exports = { buildWindowsMediaScript };
