// Enumerate desktop windows, not processes that happen to have a main title.
const WINDOWS_INVENTORY_SCRIPT = `
$ErrorActionPreference = 'Stop'
if (-not ('SiaWindowInventoryV1' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public class SiaWindowInventoryV1 {
  public class Entry {
    public int Id;
    public string ProcessName;
    public string MainWindowTitle;
    public bool Minimized;
    public string Handle;
  }
  delegate bool Callback(IntPtr window, IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr param);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int length);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
  public static Entry[] Read() {
    var entries = new List<Entry>();
    EnumWindows(delegate(IntPtr window, IntPtr unused) {
      if (!IsWindowVisible(window)) return true;
      int cloaked;
      if (DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      int style = GetWindowLong(window, -20);
      if ((style & 0x80) != 0) return true;
      if (GetWindow(window, 4) != IntPtr.Zero && (style & 0x40000) == 0) return true;
      var title = new StringBuilder(4096);
      GetWindowText(window, title, title.Capacity);
      string text = title.ToString().Trim();
      if (text.Length == 0 || text == "Program Manager") return true;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      string name;
      try { name = Process.GetProcessById((int)pid).ProcessName; } catch { return true; }
      entries.Add(new Entry { Id = (int)pid, ProcessName = name, MainWindowTitle = text,
        Minimized = IsIconic(window), Handle = window.ToInt64().ToString() });
      return true;
    }, IntPtr.Zero);
    return entries.ToArray();
  }
}
'@
}
ConvertTo-Json -InputObject @([SiaWindowInventoryV1]::Read()) -Compress
`;

module.exports = { WINDOWS_INVENTORY_SCRIPT };
