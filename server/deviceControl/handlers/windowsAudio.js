const CSHARP = String.raw`
using System;
using System.Runtime.InteropServices;

public enum SiaAudioDataFlow { Render = 0, Capture = 1, All = 2 }
public enum SiaAudioRole { Console = 0, Multimedia = 1, Communications = 2 }

[ComImport]
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISiaMMDeviceEnumerator {
  [PreserveSig] int EnumAudioEndpoints(SiaAudioDataFlow dataFlow, uint stateMask, out IntPtr devices);
  [PreserveSig] int GetDefaultAudioEndpoint(SiaAudioDataFlow dataFlow, SiaAudioRole role, out ISiaMMDevice endpoint);
  [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out ISiaMMDevice endpoint);
  [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
  [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
}

[ComImport]
[Guid("D666063F-1587-4E43-81F1-B948E807363F")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISiaMMDevice {
  [PreserveSig] int Activate(ref Guid interfaceId, uint classContext, IntPtr activationParams, [MarshalAs(UnmanagedType.Interface)] out ISiaAudioEndpointVolume endpointVolume);
  [PreserveSig] int OpenPropertyStore(uint access, out IntPtr properties);
  [PreserveSig] int GetId(out IntPtr id);
  [PreserveSig] int GetState(out uint state);
}

[ComImport]
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISiaAudioEndpointVolume {
  [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
  [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
  [PreserveSig] int GetChannelCount(out uint channelCount);
  [PreserveSig] int SetMasterVolumeLevel(float levelDb, ref Guid eventContext);
  [PreserveSig] int GetMasterVolumeLevel(out float levelDb);
  [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid eventContext);
  [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
  [PreserveSig] int SetChannelVolumeLevel(uint channel, float levelDb, ref Guid eventContext);
  [PreserveSig] int GetChannelVolumeLevel(uint channel, out float levelDb);
  [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid eventContext);
  [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
  [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid eventContext);
  [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  [PreserveSig] int GetVolumeStepInfo(out uint step, out uint stepCount);
  [PreserveSig] int VolumeStepUp(ref Guid eventContext);
  [PreserveSig] int VolumeStepDown(ref Guid eventContext);
  [PreserveSig] int QueryHardwareSupport(out uint hardwareSupportMask);
  [PreserveSig] int GetVolumeRange(out float minDb, out float maxDb, out float incrementDb);
}

public static class SiaWindowsAudio {
  private static ISiaAudioEndpointVolume GetEndpoint() {
    var type = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"));
    var enumerator = (ISiaMMDeviceEnumerator)Activator.CreateInstance(type);
    ISiaMMDevice device;
    Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(SiaAudioDataFlow.Render, SiaAudioRole.Multimedia, out device));
    var iid = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
    ISiaAudioEndpointVolume endpoint;
    Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out endpoint));
    return endpoint;
  }

  public static void SetMute(bool mute) {
    var endpoint = GetEndpoint();
    var context = Guid.Empty;
    Marshal.ThrowExceptionForHR(endpoint.SetMute(mute, ref context));
  }

  public static void SetVolume(float scalar) {
    if (scalar < 0.0f || scalar > 1.0f) throw new ArgumentOutOfRangeException("scalar");
    var endpoint = GetEndpoint();
    var context = Guid.Empty;
    Marshal.ThrowExceptionForHR(endpoint.SetMasterVolumeLevelScalar(scalar, ref context));
  }
}
`;

function buildWindowsAudioScript({ mute, level } = {}) {
  if (mute !== true && mute !== false && !Number.isFinite(level)) {
    throw new TypeError("A mute state or numeric volume level is required.");
  }
  const command = typeof mute === "boolean"
    ? `[SiaWindowsAudio]::SetMute($${mute ? "true" : "false"})`
    : `[SiaWindowsAudio]::SetVolume(${Math.max(0, Math.min(100, level)) / 100})`;
  return `$ErrorActionPreference = 'Stop'\n$source = @'\n${CSHARP}\n'@\nAdd-Type -TypeDefinition $source -ErrorAction Stop\n${command}\n`;
}

module.exports = { buildWindowsAudioScript };
