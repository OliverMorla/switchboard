import { INTEGRITY_CS } from '../../shared/win-integrity'
import type { WinHelper } from '../winhelper'

/**
 * The Windows side of background computer use (apps.ts), one JSON line for each command line:
 *
 *   displays              every monitor: device, bounds, work area, primary, and the monitor's own
 *                         name and PnP code from its EDID (how the TV is told apart; numbers change)
 *   window <hwnd>         where a window is: exists, minimized, maximized, rect, pid, monitor
 *   park <hwnd> <device>  move a window onto that monitor's work area without activating it; a
 *                         minimized one is shown again, unactivated (UI Automation can't reach it)
 *   watch <ms>            start sampling the foreground window, the cursor and keyboard focus
 *   mark                  what changed since the last mark (or since watch), then start again
 *   unwatch               stop sampling
 *   now                   one sample
 *   windows               top-level windows: id, title, app, pid, minimized, foreground, rect, monitor
 *   snap <target> <depth> <max>
 *                         a window's (w-<hwnd>) or an element's (@ref) UI Automation tree, refs on
 *                         every node; the elements stay alive here until 16 newer snapshots
 *   act <ref> <action> [base64 value] [amount]
 *                         click, set_value, clear, toggle, check, uncheck, expand, collapse,
 *                         select, scroll_up/down/left/right, scroll_to
 *   get <ref> <property>  text, value, name, states, role, bounds
 *
 * UI Automation here runs with AutoSetFocus off (IUIAutomation2): by default a pattern call first
 * gives the element keyboard focus, which brings its window to the front. agent-desktop's headless
 * mode leaves it on (measured: its clicks took the foreground), which is why this exists.
 * It never activates a window, moves the cursor or sends input. Values of password fields are
 * never read or set.
 */
const CS = String.raw`
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class SbApps {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct MI { public int cb; public RECT Mon; public RECT Work; public int Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct DD { public int cb; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Name; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Str; public int Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Id; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Key; }
  [StructLayout(LayoutKind.Sequential)] struct GTI { public int cbSize, flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
  [StructLayout(LayoutKind.Sequential)] struct WP { public int len, flags, show; public POINT min, max; public RECT normal; }
  delegate bool MonProc(IntPtr m, IntPtr dc, ref RECT r, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonProc cb, IntPtr p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfoW(IntPtr m, ref MI i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevicesW(string d, uint i, ref DD o, uint f);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GTI g);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h, ref WP p);
  [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr h, ref WP p);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint f);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  delegate bool WinProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(WinProc cb, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, WinProc cb, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

  public static void Say(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }
  static string Str(string s) {
    if (s == null) return "null";
    var b = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < ' ') b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }
  static string Rect(RECT r) { return "{\"x\":" + r.L + ",\"y\":" + r.T + ",\"w\":" + (r.R - r.L) + ",\"h\":" + (r.B - r.T) + "}"; }
  static string Hwnd(IntPtr h) { return h.ToInt64().ToString(CultureInfo.InvariantCulture); }

  public static void Init() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
    // Titles and UI text in any language: UTF-8 both ways, without a byte-order mark.
    // (A program without a console can't set Console.OutputEncoding, so the streams are wrapped.)
    var o = new System.IO.StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)); o.AutoFlush = true; Console.SetOut(o);
    Console.SetIn(new System.IO.StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)));
  }
  public static IntPtr Foreground() { return GetForegroundWindow(); }
  public static string WhoOf(IntPtr h) { return Who(h); }
  public static string RectJson(RECT r) { return Rect(r); }

  // Top-level windows a person can see: visible, titled, unowned, not cloaked (another virtual
  // desktop, or a suspended Store app). A Store app's frame belongs to ApplicationFrameHost; the app
  // is the process behind its content window. The window in front is always listed, even a dialog
  // that belongs to another window (Windows' passkey dialog belongs to Chrome's), and "protected"
  // marks one that runs above our level: Windows keeps our input and UI Automation out of it.
  public static string Windows() {
    var o = new StringBuilder("{\"windows\":[");
    string sep = "";
    IntPtr fg = GetForegroundWindow();
    EnumWindows(delegate (IntPtr h, IntPtr p) {
      if (!IsWindowVisible(h) || (GetWindow(h, 4) != IntPtr.Zero && h != fg)) return true;
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      var t = new StringBuilder(512); GetWindowTextW(h, t, 512); if (t.Length == 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      string proc = ProcName(pid);
      if (proc == "ApplicationFrameHost") {
        uint inner = 0;
        EnumChildWindows(h, delegate (IntPtr c, IntPtr q) { uint cp; GetWindowThreadProcessId(c, out cp); if (cp != pid) { inner = cp; return false; } return true; }, IntPtr.Zero);
        if (inner != 0) { pid = inner; proc = ProcName(inner); }
      }
      RECT r; GetWindowRect(h, out r);
      string ignored; int il = SbIntegrity.Of(pid, out ignored);
      bool guarded = il < 0 || il > (SbIntegrity.Self() > 0 ? SbIntegrity.Self() : 0x2000);
      o.Append(sep).Append("{\"id\":\"w-").Append(Hwnd(h)).Append("\",\"title\":").Append(Str(t.ToString())).Append(",\"app\":").Append(Str(proc + ".exe")).Append(",\"pid\":").Append(pid)
        .Append(",\"minimized\":").Append(IsIconic(h) ? "true" : "false").Append(",\"foreground\":").Append(h == fg ? "true" : "false").Append(",\"rect\":").Append(Rect(r)).Append(",\"device\":").Append(Str(DeviceOf(h))).Append(guarded ? ",\"protected\":true" : "").Append('}');
      sep = ",";
      return true;
    }, IntPtr.Zero);
    return o.Append("]}").ToString();
  }

  // The monitor's own name, from the EDID Windows keeps for it (descriptor 0xFC), e.g. "HISENSE".
  static string EdidName(string code, string instance) {
    try {
      using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Enum\DISPLAY\" + code + @"\" + instance + @"\Device Parameters")) {
        var e = k == null ? null : k.GetValue("EDID") as byte[];
        if (e == null || e.Length < 128) return "";
        for (int at = 54; at <= 108; at += 18) {
          if (e[at] != 0 || e[at + 1] != 0 || e[at + 3] != 0xFC) continue;
          var s = new StringBuilder();
          for (int i = at + 5; i < at + 18 && e[i] != 0x0A; i++) s.Append((char)e[i]);
          return s.ToString().Trim();
        }
      }
    } catch { }
    return "";
  }

  public static string Displays() {
    var o = new StringBuilder("{\"displays\":[");
    string sep = "";
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr m, IntPtr dc, ref RECT r, IntPtr p) {
      var mi = new MI(); mi.cb = Marshal.SizeOf(typeof(MI));
      if (!GetMonitorInfoW(m, ref mi)) return true;
      string code = "", name = "";
      var d = new DD(); d.cb = Marshal.SizeOf(typeof(DD));
      // \\?\DISPLAY#HEC8490#5&2a1b&0&UID4353#{...}: the PnP code, and the instance the EDID is under.
      if (EnumDisplayDevicesW(mi.Device, 0, ref d, 1) && d.Id != null) {
        var parts = d.Id.Split('#');
        if (parts.Length >= 3) { code = parts[1]; name = EdidName(parts[1], parts[2]); }
      }
      o.Append(sep).Append("{\"device\":").Append(Str(mi.Device)).Append(",\"code\":").Append(Str(code)).Append(",\"name\":").Append(Str(name))
        .Append(",\"primary\":").Append((mi.Flags & 1) != 0 ? "true" : "false").Append(",\"bounds\":").Append(Rect(mi.Mon)).Append(",\"work\":").Append(Rect(mi.Work)).Append('}');
      sep = ",";
      return true;
    }, IntPtr.Zero);
    return o.Append("]}").ToString();
  }

  static string DeviceOf(IntPtr h) {
    var mi = new MI(); mi.cb = Marshal.SizeOf(typeof(MI));
    return GetMonitorInfoW(MonitorFromWindow(h, 2), ref mi) ? mi.Device : "";
  }
  static string ProcName(uint pid) {
    try { using (var p = System.Diagnostics.Process.GetProcessById((int)pid)) return p.ProcessName; } catch { return ""; }
  }

  public static string Window(IntPtr h) {
    if (!IsWindow(h)) return "{\"exists\":false}";
    uint pid; GetWindowThreadProcessId(h, out pid);
    RECT r; GetWindowRect(h, out r);
    return "{\"exists\":true,\"minimized\":" + (IsIconic(h) ? "true" : "false") + ",\"maximized\":" + (IsZoomed(h) ? "true" : "false") + ",\"rect\":" + Rect(r)
      + ",\"pid\":" + pid + ",\"process\":" + Str(ProcName(pid)) + ",\"device\":" + Str(DeviceOf(h)) + "}";
  }

  // SW_SHOWNOACTIVATE: shown (restored from minimized or maximized) without becoming the foreground window.
  const int SHOWNOACTIVATE = 4;
  const uint NOACTIVATE = 0x10, NOZORDER = 0x4, NOOWNERZORDER = 0x200;
  public static string Park(IntPtr h, string device) {
    if (!IsWindow(h)) return "{\"ok\":false,\"error\":\"gone\"}";
    RECT work = new RECT(); bool found = false;
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr m, IntPtr dc, ref RECT r, IntPtr p) {
      var mi = new MI(); mi.cb = Marshal.SizeOf(typeof(MI));
      if (GetMonitorInfoW(m, ref mi) && string.Equals(mi.Device, device, StringComparison.OrdinalIgnoreCase)) { work = mi.Work; found = true; }
      return true;
    }, IntPtr.Zero);
    if (!found) return "{\"ok\":false,\"error\":\"no such display\"}";
    IntPtr fg = GetForegroundWindow();
    bool wasMin = IsIconic(h), wasMax = IsZoomed(h);
    var wp = new WP(); wp.len = Marshal.SizeOf(typeof(WP));
    if (!GetWindowPlacement(h, ref wp)) return "{\"ok\":false,\"error\":\"placement\"}";
    // Keep its size where it fits, centred on the work area.
    int ww = Math.Min(wp.normal.R - wp.normal.L, work.R - work.L), wh = Math.Min(wp.normal.B - wp.normal.T, work.B - work.T);
    if (ww < 200) ww = Math.Min(800, work.R - work.L);
    if (wh < 150) wh = Math.Min(600, work.B - work.T);
    int x = work.L + (work.R - work.L - ww) / 2, y = work.T + (work.B - work.T - wh) / 2;
    bool ok;
    if (wasMin || wasMax) {
      // The normal rect is in workspace coordinates; for these monitors (no taskbar on top or left) they match.
      wp.flags = 0; wp.show = SHOWNOACTIVATE;
      wp.normal.L = x; wp.normal.T = y; wp.normal.R = x + ww; wp.normal.B = y + wh;
      ok = SetWindowPlacement(h, ref wp);
    } else ok = true;
    // Screen coordinates, without changing the z-order or activating it.
    ok = SetWindowPos(h, IntPtr.Zero, x, y, ww, wh, NOACTIVATE | NOZORDER | NOOWNERZORDER) && ok;
    RECT after; GetWindowRect(h, out after);
    return "{\"ok\":" + (ok ? "true" : "false") + ",\"wasMinimized\":" + (wasMin ? "true" : "false") + ",\"wasMaximized\":" + (wasMax ? "true" : "false")
      + ",\"rect\":" + Rect(after) + ",\"device\":" + Str(DeviceOf(h)) + ",\"minimized\":" + (IsIconic(h) ? "true" : "false")
      + ",\"foregroundKept\":" + (GetForegroundWindow() == fg ? "true" : "false") + "}";
  }

  // ── Watching for interruptions ──
  struct Sample { public IntPtr Fg, Focus; public int X, Y; }
  static Sample Read() {
    var s = new Sample(); s.Fg = GetForegroundWindow();
    POINT p; if (GetCursorPos(out p)) { s.X = p.X; s.Y = p.Y; }
    var g = new GTI(); g.cbSize = Marshal.SizeOf(typeof(GTI));
    uint pid; uint tid = s.Fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(s.Fg, out pid);
    if (tid != 0 && GetGUIThreadInfo(tid, ref g)) s.Focus = g.hwndFocus;
    return s;
  }
  static string Who(IntPtr h) {
    if (h == IntPtr.Zero) return "{\"hwnd\":\"0\"}";
    uint pid; GetWindowThreadProcessId(h, out pid);
    return "{\"hwnd\":\"" + Hwnd(h) + "\",\"pid\":" + pid + ",\"process\":" + Str(ProcName(pid)) + "}";
  }
  static string Show(Sample s) { return "{\"foreground\":" + Who(s.Fg) + ",\"focus\":" + Who(s.Focus) + ",\"cursor\":{\"x\":" + s.X + ",\"y\":" + s.Y + "}}"; }
  public static string Now() { return Show(Read()); }

  static readonly object gate = new object();
  static Thread watcher;
  static volatile int every;
  static int samples, maxGap;
  static long since, last;
  static Sample prev;
  static List<string> changes = new List<string>();
  static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();

  public static string Watch(int ms) {
    lock (gate) {
      every = Math.Max(5, Math.Min(1000, ms));
      if (watcher == null) {
        prev = Read(); samples = 1; maxGap = 0; since = last = clock.ElapsedMilliseconds; changes.Clear();
        watcher = new Thread(Loop); watcher.IsBackground = true; watcher.Start();
      }
    }
    return "{\"ok\":true,\"every\":" + every + "}";
  }
  public static string Unwatch() { lock (gate) { every = 0; watcher = null; } return "{\"ok\":true}"; }
  static void Loop() {
    var me = Thread.CurrentThread;
    while (true) {
      int ms = every;
      if (ms == 0 || watcher != me) return;
      Thread.Sleep(ms);
      var s = Read();
      lock (gate) {
        if (watcher != me) return;
        long t = clock.ElapsedMilliseconds;
        maxGap = Math.Max(maxGap, (int)(t - last)); last = t; samples++;
        if (changes.Count < 200) {
          if (s.Fg != prev.Fg) changes.Add("{\"t\":" + (t - since) + ",\"kind\":\"foreground\",\"from\":" + Who(prev.Fg) + ",\"to\":" + Who(s.Fg) + "}");
          else if (s.Focus != prev.Focus) changes.Add("{\"t\":" + (t - since) + ",\"kind\":\"focus\",\"from\":" + Who(prev.Focus) + ",\"to\":" + Who(s.Focus) + "}");
          if (s.X != prev.X || s.Y != prev.Y) changes.Add("{\"t\":" + (t - since) + ",\"kind\":\"cursor\",\"from\":{\"x\":" + prev.X + ",\"y\":" + prev.Y + "},\"to\":{\"x\":" + s.X + ",\"y\":" + s.Y + "}}");
        }
        prev = s;
      }
    }
  }
  public static string Mark() {
    lock (gate) {
      long t = clock.ElapsedMilliseconds;
      var o = "{\"watching\":" + (watcher != null ? "true" : "false") + ",\"ms\":" + (t - since) + ",\"samples\":" + samples + ",\"maxGap\":" + maxGap
        + ",\"changes\":[" + string.Join(",", changes.ToArray()) + "],\"now\":" + Show(prev) + "}";
      changes.Clear(); samples = 0; maxGap = 0; since = last = t;
      return o;
    }
  }

  public static string Handle(string line) {
    var w = line.Trim().Split(new[] { ' ' }, 3, StringSplitOptions.RemoveEmptyEntries);
    if (w.Length == 0) return "{}";
    long h;
    switch (w[0]) {
      case "displays": return Displays();
      case "window": return w.Length > 1 && long.TryParse(w[1], out h) ? Window(new IntPtr(h)) : "{\"exists\":false}";
      case "park": return w.Length > 2 && long.TryParse(w[1], out h) ? Park(new IntPtr(h), w[2]) : "{\"ok\":false,\"error\":\"usage\"}";
      case "watch": { int ms; return Watch(w.Length > 1 && int.TryParse(w[1], out ms) ? ms : 50); }
      case "mark": return Mark();
      case "unwatch": return Unwatch();
      case "now": return Now();
      case "windows": return Windows();
      case "uia": return SbUia.FocusSetting();
      case "snap": {
        int depth = 12, max = 1500;
        if (w.Length > 2) { var dm = w[2].Split(' '); int.TryParse(dm[0], out depth); if (dm.Length > 1) int.TryParse(dm[1], out max); }
        return w.Length > 1 ? SbUia.Snap(w[1], Math.Max(1, Math.Min(40, depth)), Math.Max(10, Math.Min(5000, max))) : "{\"ok\":false,\"code\":\"BAD_TARGET\"}";
      }
      case "act": {
        if (w.Length < 3) return "{\"ok\":false,\"code\":\"BAD_ACTION\"}";
        var rest = w[2].Split(' ');
        string value = rest.Length > 1 && rest[1] != "-" ? Encoding.UTF8.GetString(Convert.FromBase64String(rest[1])) : null;
        int amount = 3; if (rest.Length > 2) int.TryParse(rest[2], out amount);
        return SbUia.Act(w[1], rest[0], value, amount);
      }
      case "get": return w.Length > 2 ? SbUia.Get(w[1], w[2]) : "{\"ok\":false,\"code\":\"BAD_PROPERTY\"}";
    }
    return "{\"error\":\"unknown\"}";
  }
}

// ── UI Automation, without focus changes ──
// Vtables from UIAutomationClient.h (Windows SDK 10.0.26100); unused slots are placeholders, in order.
[ComImport, Guid("34723aff-0c9d-49d0-9896-7ab52df8cd8a"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIA2 {
  void s0(); void s1();
  IUIAElement GetRootElement();
  IUIAElement ElementFromHandle(IntPtr hwnd);
  void s4(); void s5(); void s6(); void s7(); void s8(); void s9(); void s10(); void s11(); void s12(); void s13(); void s14();
  [return: MarshalAs(UnmanagedType.IUnknown)] object get_ControlViewCondition();
  void s16();
  IUIACache CreateCacheRequest();
  void s18(); void s19(); void s20(); void s21(); void s22(); void s23(); void s24(); void s25(); void s26(); void s27(); void s28(); void s29();
  void s30(); void s31(); void s32(); void s33(); void s34(); void s35(); void s36(); void s37(); void s38(); void s39(); void s40(); void s41();
  void s42(); void s43(); void s44(); void s45(); void s46(); void s47(); void s48(); void s49(); void s50(); void s51(); void s52(); void s53(); void s54();
  int get_AutoSetFocus();
  void put_AutoSetFocus(int value);
}
[ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAElement {
  void SetFocus_Never();
  void s1(); void s2(); void s3(); void s4(); void s5();
  IUIAElement BuildUpdatedCache(IUIACache request);
  [return: MarshalAs(UnmanagedType.Struct)] object GetCurrentPropertyValue(int id);
  void s8();
  [return: MarshalAs(UnmanagedType.Struct)] object GetCachedPropertyValue(int id);
  void s10(); void s11(); void s12();
  [return: MarshalAs(UnmanagedType.IUnknown)] object GetCurrentPattern(int id);
  void s14(); void s15();
  IUIAArray GetCachedChildren();
  int get_CurrentProcessId();
  void s18(); void s19();
  [return: MarshalAs(UnmanagedType.BStr)] string get_CurrentName();
  void s21(); void s22(); void s23(); void s24();
  int get_CurrentIsEnabled();
  void s26(); void s27(); void s28(); void s29(); void s30(); void s31(); void s32();
  IntPtr get_CurrentNativeWindowHandle();
  void s34();
  int get_CurrentIsOffscreen();
  void s36(); void s37(); void s38(); void s39();
  SbApps.RECT get_CurrentBoundingRectangle();
}
[ComImport, Guid("14314595-b4bc-4055-95f2-58f2e42c9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAArray { int get_Length(); IUIAElement GetElement(int i); }
[ComImport, Guid("b32a92b5-bc25-4078-9c08-d7ee95c48e03"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIACache {
  void AddProperty(int id); void AddPattern(int id); void s2(); void s3();
  void put_TreeScope(int scope); void s5();
  void put_TreeFilter([MarshalAs(UnmanagedType.IUnknown)] object filter);
}
[ComImport, Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAInvoke { void Invoke(); }
[ComImport, Guid("a94cd8b1-0844-4cd6-9d2d-640537ab39e9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAValue { void SetValue([MarshalAs(UnmanagedType.BStr)] string v); [return: MarshalAs(UnmanagedType.BStr)] string get_CurrentValue(); int get_CurrentIsReadOnly(); }
[ComImport, Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAToggle { void Toggle(); int get_CurrentToggleState(); }
[ComImport, Guid("619be086-1f4e-4ee4-bafa-210128738730"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAExpand { void Expand(); void Collapse(); int get_CurrentExpandCollapseState(); }
[ComImport, Guid("a8efa66a-0fda-421a-9194-38021f3578ea"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIASelectionItem { void Select(); }
[ComImport, Guid("b488300f-d015-4f19-9c29-bb595e3645ef"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAScrollItem { void ScrollIntoView(); }
[ComImport, Guid("88f4d42a-e881-459d-a77c-73bbbb7e02dc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAScroll { void Scroll(int horizontal, int vertical); }
[ComImport, Guid("828055ad-355b-4435-86d5-3b51c14a9b1b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIALegacy { void Select(int flags); void DoDefaultAction(); void SetValue([MarshalAs(UnmanagedType.LPWStr)] string v); }

public static class SbUia {
  const int P_PID = 30002, P_TYPE = 30003, P_NAME = 30005, P_FOCUS = 30008, P_ENABLED = 30010, P_AID = 30011, P_PASSWORD = 30019, P_OFFSCREEN = 30022,
    P_HAS_EXPAND = 30028, P_HAS_INVOKE = 30031, P_HAS_SCROLL = 30034, P_HAS_SCROLLITEM = 30035, P_HAS_SELITEM = 30036, P_HAS_TOGGLE = 30041, P_HAS_VALUE = 30043,
    P_VALUE = 30045, P_READONLY = 30046, P_EXPANDSTATE = 30070, P_SELECTED = 30079, P_TOGGLESTATE = 30086, P_HAS_LEGACY = 30090, P_LEGACYVALUE = 30093;
  const int INVOKE = 10000, VALUE = 10002, SCROLL = 10004, EXPAND = 10005, SELITEM = 10010, TOGGLE = 10015, SCROLLITEM = 10017, LEGACY = 10018;
  static readonly int[] PROPS = { P_PID, P_TYPE, P_NAME, P_FOCUS, P_ENABLED, P_AID, P_PASSWORD, P_OFFSCREEN, P_HAS_EXPAND, P_HAS_INVOKE, P_HAS_SCROLL, P_HAS_SCROLLITEM, P_HAS_SELITEM, P_HAS_TOGGLE, P_HAS_VALUE, P_VALUE, P_READONLY, P_EXPANDSTATE, P_SELECTED, P_TOGGLESTATE, P_HAS_LEGACY, P_LEGACYVALUE };
  static readonly string[] ROLES = { "button", "calendar", "checkbox", "combobox", "textfield", "link", "image", "listitem", "list", "menu", "menubar", "menuitem", "progressbar", "radiobutton", "scrollbar", "slider", "spinner", "statusbar", "tab", "tabitem", "text", "toolbar", "tooltip", "tree", "treeitem", "custom", "group", "thumb", "datagrid", "dataitem", "document", "splitbutton", "window", "pane", "header", "headeritem", "table", "titlebar", "separator", "semanticzoom", "appbar" };

  static IUIA2 uia;
  static IUIA2 Uia() {
    if (uia == null) {
      var o = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("e22ad333-b25f-460c-83d0-0581107395c9")));
      uia = (IUIA2)o;
      // The point of all this: pattern calls don't move keyboard focus, so the window stays behind.
      uia.put_AutoSetFocus(0);
    }
    return uia;
  }
  public static string FocusSetting() { return "{\"autoSetFocus\":" + (Uia().get_AutoSetFocus() != 0 ? "true" : "false") + "}"; }

  // Snapshots: their elements, live, by snapshot id. Oldest dropped after 16.
  static readonly Dictionary<string, List<IUIAElement>> snaps = new Dictionary<string, List<IUIAElement>>();
  static readonly List<string> order = new List<string>();
  static readonly Random rnd = new Random();
  static string NewId() { const string a = "abcdefghijklmnopqrstuvwxyz0123456789"; var b = new StringBuilder("s"); for (int i = 0; i < 10; i++) b.Append(a[rnd.Next(a.Length)]); return b.ToString(); }

  static IUIAElement Resolve(string r, out string error) {
    error = null;
    var m = System.Text.RegularExpressions.Regex.Match(r ?? "", "^@(s[a-z0-9]+):e(\\d+)$");
    List<IUIAElement> list;
    if (!m.Success) { error = "BAD_REF"; return null; }
    if (!snaps.TryGetValue(m.Groups[1].Value, out list)) { error = "SNAPSHOT_GONE"; return null; }
    int i = int.Parse(m.Groups[2].Value) - 1;
    if (i < 0 || i >= list.Count) { error = "BAD_REF"; return null; }
    return list[i];
  }

  static bool B(object v) { return v is bool && (bool)v; }
  static int I(object v) { return v is int ? (int)v : -1; }
  static string S(object v) { return v as string; }
  static string Q(string s) {
    if (s == null) return "null";
    var b = new StringBuilder("\"");
    foreach (char c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < ' ') b.Append("\\u").Append(((int)c).ToString("x4")); else b.Append(c); }
    return b.Append('"').ToString();
  }
  static string Cut(string s, int n) { return s == null ? null : s.Length > n ? s.Substring(0, n) + "…" : s; }

  public static string Snap(string target, int depth, int max) {
    IUIAElement root; string err;
    if (target.StartsWith("w-")) {
      long h;
      if (!long.TryParse(target.Substring(2), out h)) return "{\"ok\":false,\"code\":\"BAD_WINDOW\"}";
      try { root = Uia().ElementFromHandle(new IntPtr(h)); } catch (Exception e) { return "{\"ok\":false,\"code\":\"WINDOW_GONE\",\"message\":" + Q(e.Message) + "}"; }
    } else {
      root = Resolve(target, out err);
      if (root == null) return "{\"ok\":false,\"code\":\"" + err + "\"}";
    }
    var req = Uia().CreateCacheRequest();
    foreach (int p in PROPS) req.AddProperty(p);
    req.put_TreeScope(7);
    req.put_TreeFilter(Uia().get_ControlViewCondition());
    IUIAElement cached;
    try { cached = root.BuildUpdatedCache(req); } catch (COMException e) { return "{\"ok\":false,\"code\":\"" + ((uint)e.ErrorCode == 0x80040201 ? "STALE_REF" : "UIA_FAILED") + "\",\"message\":" + Q(e.Message) + "}"; }
    var id = NewId();
    var list = new List<IUIAElement>();
    snaps[id] = list; order.Add(id);
    while (order.Count > 16) { snaps.Remove(order[0]); order.RemoveAt(0); }
    var o = new StringBuilder();
    int count = 0; bool cut = false;
    Node(cached, id, list, o, 0, depth, max, ref count, ref cut);
    return "{\"ok\":true,\"snapshot\":\"" + id + "\",\"count\":" + count + ",\"cut\":" + (cut ? "true" : "false") + ",\"tree\":" + o + "}";
  }

  static void Node(IUIAElement e, string id, List<IUIAElement> list, StringBuilder o, int level, int depth, int max, ref int count, ref bool cut) {
    list.Add(e); count++;
    int type = I(e.GetCachedPropertyValue(P_TYPE));
    string role = type >= 50000 && type - 50000 < ROLES.Length ? ROLES[type - 50000] : "node";
    bool password = B(e.GetCachedPropertyValue(P_PASSWORD));
    string value = null;
    if (!password) { value = B(e.GetCachedPropertyValue(P_HAS_VALUE)) ? S(e.GetCachedPropertyValue(P_VALUE)) : null; if (string.IsNullOrEmpty(value) && B(e.GetCachedPropertyValue(P_HAS_LEGACY))) value = S(e.GetCachedPropertyValue(P_LEGACYVALUE)); }
    o.Append("{\"ref\":\"@").Append(id).Append(":e").Append(list.Count).Append("\",\"role\":\"").Append(role).Append('"');
    string name = S(e.GetCachedPropertyValue(P_NAME));
    if (!string.IsNullOrEmpty(name)) o.Append(",\"name\":").Append(Q(Cut(name, 300)));
    if (!string.IsNullOrEmpty(value)) o.Append(",\"value\":").Append(Q(Cut(value, 2000)));
    string aid = S(e.GetCachedPropertyValue(P_AID));
    if (!string.IsNullOrEmpty(aid) && !System.Text.RegularExpressions.Regex.IsMatch(aid, "^\\d+$")) o.Append(",\"id\":").Append(Q(Cut(aid, 80)));
    var st = new List<string>();
    if (!B(e.GetCachedPropertyValue(P_ENABLED))) st.Add("disabled");
    if (B(e.GetCachedPropertyValue(P_OFFSCREEN))) st.Add("offscreen");
    if (B(e.GetCachedPropertyValue(P_FOCUS))) st.Add("focused");
    if (password) st.Add("password");
    int ts = B(e.GetCachedPropertyValue(P_HAS_TOGGLE)) ? I(e.GetCachedPropertyValue(P_TOGGLESTATE)) : -1;
    if (ts == 1) st.Add("checked"); else if (ts == 2) st.Add("mixed");
    int es = B(e.GetCachedPropertyValue(P_HAS_EXPAND)) ? I(e.GetCachedPropertyValue(P_EXPANDSTATE)) : -1;
    if (es == 1) st.Add("expanded"); else if (es == 0) st.Add("collapsed");
    if (B(e.GetCachedPropertyValue(P_HAS_SELITEM)) && B(e.GetCachedPropertyValue(P_SELECTED))) st.Add("selected");
    if (B(e.GetCachedPropertyValue(P_HAS_VALUE)) && B(e.GetCachedPropertyValue(P_READONLY))) st.Add("readonly");
    if (st.Count > 0) o.Append(",\"states\":[\"").Append(string.Join("\",\"", st.ToArray())).Append("\"]");
    var acts = new List<string>();
    if (B(e.GetCachedPropertyValue(P_HAS_INVOKE))) acts.Add("click");
    if (B(e.GetCachedPropertyValue(P_HAS_VALUE)) && !B(e.GetCachedPropertyValue(P_READONLY)) && !password && type != 50037 && type != 50032) acts.Add("set_value");
    if (ts >= 0) acts.Add("toggle");
    if (es >= 0) acts.Add(es == 1 ? "collapse" : "expand");
    if (B(e.GetCachedPropertyValue(P_HAS_SELITEM))) acts.Add("select");
    if (B(e.GetCachedPropertyValue(P_HAS_SCROLL))) acts.Add("scroll");
    if (acts.Count == 0 && B(e.GetCachedPropertyValue(P_HAS_LEGACY)) && (type == 50000 || type == 50011 || type == 50005 || type == 50007)) acts.Add("click");
    if (acts.Count > 0) o.Append(",\"actions\":[\"").Append(string.Join("\",\"", acts.ToArray())).Append("\"]");
    IUIAArray kids = null;
    try { kids = e.GetCachedChildren(); } catch { }
    int n = kids == null ? 0 : kids.get_Length();
    if (n > 0) {
      if (level + 1 >= depth || count >= max) { o.Append(",\"more\":").Append(n); cut = cut || count >= max; }
      else {
        o.Append(",\"children\":[");
        for (int i = 0; i < n; i++) {
          if (count >= max) { cut = true; o.Append(i > 0 ? "," : "").Append("{\"role\":\"node\",\"more\":").Append(n - i).Append('}'); break; }
          if (i > 0) o.Append(',');
          Node(kids.GetElement(i), id, list, o, level + 1, depth, max, ref count, ref cut);
        }
        o.Append(']');
      }
    }
    o.Append('}');
  }

  static T Pattern<T>(IUIAElement e, int id) where T : class { try { return e.GetCurrentPattern(id) as T; } catch { return null; } }

  // One action, on a worker thread: a click that opens a modal dialog can block until the dialog closes.
  public static string Act(string r, string action, string value, int amount) {
    string err; var e = Resolve(r, out err);
    if (e == null) return "{\"ok\":false,\"code\":\"" + err + "\"}";
    string result = null;
    var t = new Thread(delegate () { try { result = DoAct(e, action, value, amount); } catch (COMException x) { result = "{\"ok\":false,\"code\":\"" + ((uint)x.ErrorCode == 0x80040201 ? "STALE_REF" : (uint)x.ErrorCode == 0x80131509 ? "NOT_ACTIONABLE" : "UIA_FAILED") + "\",\"message\":" + Q(x.Message) + "}"; } catch (Exception x) { result = "{\"ok\":false,\"code\":\"FAILED\",\"message\":" + Q(x.Message) + "}"; } });
    t.IsBackground = true;
    t.SetApartmentState(ApartmentState.MTA);
    IntPtr fg = SbApps.Foreground();
    t.Start();
    bool done = t.Join(4000);
    IntPtr after = SbApps.Foreground();
    string moved = after != fg ? ",\"foregroundMoved\":" + SbApps.WhoOf(after) : "";
    if (!done) return "{\"ok\":true,\"delivery\":\"pending\",\"note\":\"still running after 4 s: it may have opened a dialog\"" + moved + "}";
    return result.Substring(0, result.Length - 1) + moved + "}";
  }

  static string Done(string delivery) { return "{\"ok\":true,\"delivery\":\"" + delivery + "\"}"; }
  static string No(string code, string message) { return "{\"ok\":false,\"code\":\"" + code + "\",\"message\":" + Q(message) + "}"; }

  static string DoAct(IUIAElement e, string action, string value, int amount) {
    if (e.get_CurrentIsEnabled() == 0) return No("DISABLED", "That control is disabled.");
    bool password = B(e.GetCurrentPropertyValue(P_PASSWORD));
    switch (action) {
      case "click": {
        var inv = Pattern<IUIAInvoke>(e, INVOKE); if (inv != null) { inv.Invoke(); return Done("delivered"); }
        var tg = Pattern<IUIAToggle>(e, TOGGLE); if (tg != null) { tg.Toggle(); return Done("delivered"); }
        var si = Pattern<IUIASelectionItem>(e, SELITEM); if (si != null) { si.Select(); return Done("delivered"); }
        var ex = Pattern<IUIAExpand>(e, EXPAND); if (ex != null) { if (ex.get_CurrentExpandCollapseState() == 1) ex.Collapse(); else ex.Expand(); return Done("delivered"); }
        var lg = Pattern<IUIALegacy>(e, LEGACY); if (lg != null) { lg.DoDefaultAction(); return Done("delivered"); }
        return No("NOT_ACTIONABLE", "It can't be clicked without the mouse.");
      }
      case "set_value": case "clear": {
        if (password) return No("PASSWORD", "That's a password field: hand this step to the user.");
        string v = action == "clear" ? "" : value ?? "";
        var vp = Pattern<IUIAValue>(e, VALUE);
        if (vp != null && vp.get_CurrentIsReadOnly() == 0) { vp.SetValue(v); string now = vp.get_CurrentValue(); return Done(now == v ? "verified" : "unverified"); }
        var lg = Pattern<IUIALegacy>(e, LEGACY); if (lg != null) { lg.SetValue(v); return Done("unverified"); }
        return No("NOT_ACTIONABLE", "That field doesn't take a value.");
      }
      case "toggle": case "check": case "uncheck": {
        var tg = Pattern<IUIAToggle>(e, TOGGLE); if (tg == null) return No("NOT_ACTIONABLE", "That isn't a checkbox or switch.");
        if (action == "toggle") { tg.Toggle(); return Done("delivered"); }
        int want = action == "check" ? 1 : 0;
        for (int i = 0; i < 3 && tg.get_CurrentToggleState() != want; i++) tg.Toggle();
        return Done(tg.get_CurrentToggleState() == want ? "verified" : "unverified");
      }
      case "expand": case "collapse": {
        var ex = Pattern<IUIAExpand>(e, EXPAND); if (ex == null) return No("NOT_ACTIONABLE", "It doesn't expand or collapse.");
        if (action == "expand") ex.Expand(); else ex.Collapse();
        return Done("delivered");
      }
      case "select": {
        if (string.IsNullOrEmpty(value)) { var si = Pattern<IUIASelectionItem>(e, SELITEM); if (si != null) { si.Select(); return Done("delivered"); } return No("NOT_ACTIONABLE", "Give value (the option to pick), or select an item's own ref."); }
        // An option inside this list or combo box, by its name.
        var req = Uia().CreateCacheRequest(); req.AddProperty(P_NAME); req.AddProperty(P_HAS_SELITEM); req.put_TreeScope(7); req.put_TreeFilter(Uia().get_ControlViewCondition());
        var found = FindItem(e.BuildUpdatedCache(req), value, 0);
        if (found != null) { var si = Pattern<IUIASelectionItem>(found, SELITEM); if (si != null) { si.Select(); return Done("delivered"); } }
        var vp = Pattern<IUIAValue>(e, VALUE);
        if (vp != null && vp.get_CurrentIsReadOnly() == 0) { vp.SetValue(value); return Done(vp.get_CurrentValue() == value ? "verified" : "unverified"); }
        return No("NO_SUCH_OPTION", "No option called that here.");
      }
      case "scroll_up": case "scroll_down": case "scroll_left": case "scroll_right": {
        var sc = Pattern<IUIAScroll>(e, SCROLL); if (sc == null) return No("NOT_ACTIONABLE", "It doesn't scroll: use the ref of the list or pane around it.");
        // ScrollAmount: SmallDecrement 1, NoAmount 2, SmallIncrement 4.
        int h = action == "scroll_left" ? 1 : action == "scroll_right" ? 4 : 2, v = action == "scroll_up" ? 1 : action == "scroll_down" ? 4 : 2;
        for (int i = 0; i < Math.Max(1, Math.Min(50, amount)); i++) sc.Scroll(h, v);
        return Done("delivered");
      }
      case "scroll_to": {
        var sc = Pattern<IUIAScrollItem>(e, SCROLLITEM); if (sc == null) return No("NOT_ACTIONABLE", "It can't be scrolled into view.");
        sc.ScrollIntoView(); return Done("delivered");
      }
    }
    return No("BAD_ACTION", "Unknown action.");
  }

  static IUIAElement FindItem(IUIAElement e, string name, int level) {
    if (level > 0 && B(e.GetCachedPropertyValue(P_HAS_SELITEM)) && string.Equals(S(e.GetCachedPropertyValue(P_NAME)), name, StringComparison.OrdinalIgnoreCase)) return e;
    IUIAArray kids = null; try { kids = e.GetCachedChildren(); } catch { }
    if (kids == null || level > 6) return null;
    for (int i = 0; i < kids.get_Length(); i++) { var f = FindItem(kids.GetElement(i), name, level + 1); if (f != null) return f; }
    return null;
  }

  public static string Get(string r, string prop) {
    string err; var e = Resolve(r, out err);
    if (e == null) return "{\"ok\":false,\"code\":\"" + err + "\"}";
    try {
      bool password = B(e.GetCurrentPropertyValue(P_PASSWORD));
      string name = S(e.GetCurrentPropertyValue(P_NAME));
      string value = password ? null : S(e.GetCurrentPropertyValue(P_VALUE));
      if (!password && string.IsNullOrEmpty(value)) value = S(e.GetCurrentPropertyValue(P_LEGACYVALUE));
      switch (prop) {
        case "name": return "{\"ok\":true,\"value\":" + Q(name) + "}";
        case "value": return password ? No("PASSWORD", "Password fields aren't read.") : "{\"ok\":true,\"value\":" + Q(value) + "}";
        case "text": return "{\"ok\":true,\"value\":" + Q(string.IsNullOrEmpty(value) ? name : value) + "}";
        case "role": { int t = I(e.GetCurrentPropertyValue(P_TYPE)); return "{\"ok\":true,\"value\":" + Q(t >= 50000 && t - 50000 < ROLES.Length ? ROLES[t - 50000] : "node") + "}"; }
        case "bounds": return "{\"ok\":true,\"value\":" + SbApps.RectJson(e.get_CurrentBoundingRectangle()) + "}";
        case "states": {
          var st = new List<string>();
          st.Add(e.get_CurrentIsEnabled() != 0 ? "enabled" : "disabled");
          if (e.get_CurrentIsOffscreen() != 0) st.Add("offscreen");
          if (B(e.GetCurrentPropertyValue(P_FOCUS))) st.Add("focused");
          var tg = Pattern<IUIAToggle>(e, TOGGLE); if (tg != null) { int s = tg.get_CurrentToggleState(); st.Add(s == 1 ? "checked" : s == 2 ? "mixed" : "unchecked"); }
          var ex = Pattern<IUIAExpand>(e, EXPAND); if (ex != null) st.Add(ex.get_CurrentExpandCollapseState() == 1 ? "expanded" : "collapsed");
          if (B(e.GetCurrentPropertyValue(P_SELECTED))) st.Add("selected");
          return "{\"ok\":true,\"value\":[\"" + string.Join("\",\"", st.ToArray()) + "\"]}";
        }
      }
      return No("BAD_PROPERTY", "Unknown property.");
    } catch (COMException x) { return No((uint)x.ErrorCode == 0x80040201 ? "STALE_REF" : "UIA_FAILED", x.Message); }
  }
}

`

const MAIN = String.raw`
public static class Program {
  public static void Main() {
    SbApps.Init();
    string line;
    while ((line = System.Console.In.ReadLine()) != null) { try { SbApps.Say(SbApps.Handle(line)); } catch (System.Exception) { SbApps.Say("{}"); } }
  }
}
`

const LOOP = `
Add-Type -TypeDefinition @'
${CS}
${INTEGRITY_CS}
'@
[SbApps]::Init()
while ($null -ne ($line = [Console]::In.ReadLine())) { try { [SbApps]::Say([SbApps]::Handle($line)) } catch { [SbApps]::Say('{}') } }
`

export const APPS_HELPER: WinHelper = { file: 'Switchboard Apps', title: 'Switchboard background app control', source: CS + INTEGRITY_CS + MAIN, ps: LOOP }
