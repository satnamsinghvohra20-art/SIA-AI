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
  const normalizedAction = String(action || "").toLowerCase().trim();

  return `
$ErrorActionPreference = 'Stop'
$accepted = $false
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
  function Get-SiaTrackIdentity($targetSession) {
    $propertiesType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]
    $properties = Wait-SiaMediaOperation ($targetSession.TryGetMediaPropertiesAsync()) $propertiesType
    if ($null -eq $properties) { return $null }
    $parts = @(
      [string]$properties.Title,
      [string]$properties.Artist,
      [string]$properties.AlbumTitle,
      [string]$properties.TrackNumber
    ) | ForEach-Object { $_.Trim() }
    $separator = [string][char]31
    $identity = $parts -join $separator
    if (-not ($parts -join '').Trim()) { return $null }
    return $identity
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
  $beforeTrack = $null
  if ('${normalizedAction}' -eq 'next' -or '${normalizedAction}' -eq 'previous' -or '${normalizedAction}' -eq 'prev') {
    $beforeTrack = Get-SiaTrackIdentity $session
  }
  $operation = $session.${method}()
  $accepted = [bool](Wait-SiaMediaOperation $operation ([type][bool]))
  $after = [string]$session.GetPlaybackInfo().PlaybackStatus
  $verified = $false
  if ($accepted -and '${normalizedAction}' -eq 'play_pause') {
    $expected = if ($before -eq 'Playing') { 'Paused' } else { 'Playing' }
    $deadline = [DateTime]::UtcNow.AddSeconds(3)
    do {
      $after = [string]$session.GetPlaybackInfo().PlaybackStatus
      if ($after -eq $expected) { $verified = $true; break }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
  } elseif ($accepted -and ('${normalizedAction}' -eq 'next' -or '${normalizedAction}' -eq 'previous' -or '${normalizedAction}' -eq 'prev')) {
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
      $afterTrack = Get-SiaTrackIdentity $session
      if ($beforeTrack -and $afterTrack -and $afterTrack -ne $beforeTrack) { $verified = $true; break }
      Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
  } elseif ($accepted -and '${normalizedAction}' -eq 'stop') {
    $deadline = [DateTime]::UtcNow.AddSeconds(3)
    do {
      $after = [string]$session.GetPlaybackInfo().PlaybackStatus
      if ($after -eq 'Stopped') { $verified = $true; break }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
  }
  $result = @{
    ok = $accepted -and $verified
    accepted = $accepted
    code = if (-not $accepted) { 'MEDIA_ACTION_REJECTED' } elseif ($verified) { 'MEDIA_ACTION_VERIFIED' } else { 'MEDIA_ACTION_UNVERIFIED' }
    action = '${normalizedAction}'
    appId = [string]$session.SourceAppUserModelId
    before = $before
    after = $after
    verified = $verified
  } | ConvertTo-Json -Compress
  [Console]::Out.Write($result)
} catch {
  $result = @{
    ok = $false
    accepted = $accepted
    code = if ($accepted) { 'MEDIA_ACTION_UNVERIFIED' } else { 'MEDIA_CONTROL_UNAVAILABLE' }
  } | ConvertTo-Json -Compress
  [Console]::Out.Write($result)
}
`;
}

module.exports = { buildWindowsMediaScript };
