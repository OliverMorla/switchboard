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
 *   launch <b64 path> <b64 args>
 *                         start an app, folder or URI the way Explorer would (ShellExecute)
 *   close <hwnd>          ask a window to close (UI Automation's WindowPattern, else WM_CLOSE),
 *                         as the X button would: an app that asks to save still asks
 *   keys <hwnd> <spec>    keys and text posted to the window's focused control, in the background
 *                         (SbKeys): plain keys and text only, no modifiers
 *   front <hwnd> <restore> <spec|->
 *                         bring the window to the front and type with SendInput (SbFront), then
 *                         give the user's window the foreground back; refused while the user is
 *                         active, on a secure desktop, into a protected window or a password field
 *
 * UI Automation here runs with AutoSetFocus off (IUIAutomation2): by default a pattern call first
 * gives the element keyboard focus, which brings its window to the front. agent-desktop's headless
 * mode leaves it on (measured: its clicks took the foreground), which is why this exists.
 * Everything but `front` leaves the foreground, focus and cursor alone; only SbFront activates a
 * window or sends input, and only when a request says front. Values of password fields are never
 * read or set, and nothing is typed into one.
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

  // Started the way Explorer starts things: an app by name or path, a folder, a document or a URI
  // (ms-settings:, shell:…). No window is activated here; the app shows its own the way it does.
  static string Launch(string path, string args) {
    try {
      var si = new System.Diagnostics.ProcessStartInfo(path, args); si.UseShellExecute = true;
      using (var p = System.Diagnostics.Process.Start(si)) { return "{\"ok\":true,\"pid\":" + (p == null ? 0 : p.Id) + "}"; }
    } catch (Exception e) { return "{\"ok\":false,\"code\":\"LAUNCH_FAILED\",\"message\":" + Str(e.Message) + "}"; }
  }

  /** Runs above our level (an admin app, a credential dialog): Windows drops our input to it. */
  public static bool Guarded(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    string ignored; int il = SbIntegrity.Of(pid, out ignored);
    return il < 0 || il > (SbIntegrity.Self() > 0 ? SbIntegrity.Self() : 0x2000);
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
        bool look = false;
        if (w.Length > 2) { var dm = w[2].Split(' '); int.TryParse(dm[0], out depth); if (dm.Length > 1) int.TryParse(dm[1], out max); look = dm.Length > 2 && dm[2] == "look"; }
        return w.Length > 1 ? SbUia.Snap(w[1], Math.Max(1, Math.Min(40, depth)), Math.Max(10, Math.Min(5000, max)), look) : "{\"ok\":false,\"code\":\"BAD_TARGET\"}";
      }
      case "act": {
        if (w.Length < 3) return "{\"ok\":false,\"code\":\"BAD_ACTION\"}";
        var rest = w[2].Split(' ');
        string value = rest.Length > 1 && rest[1] != "-" ? Encoding.UTF8.GetString(Convert.FromBase64String(rest[1])) : null;
        int amount = 3; if (rest.Length > 2) int.TryParse(rest[2], out amount);
        return SbUia.Act(w[1], rest[0], value, amount);
      }
      case "get": return w.Length > 2 ? SbUia.Get(w[1], w[2]) : "{\"ok\":false,\"code\":\"BAD_PROPERTY\"}";
      case "launch": {
        if (w.Length < 2) return "{\"ok\":false,\"code\":\"BAD_LAUNCH\"}";
        var rest = (w[1] + (w.Length > 2 ? " " + w[2] : "")).Split(' ');
        return Launch(Encoding.UTF8.GetString(Convert.FromBase64String(rest[0])), rest.Length > 1 && rest[1] != "-" ? Encoding.UTF8.GetString(Convert.FromBase64String(rest[1])) : "");
      }
      case "close": return w.Length > 1 && long.TryParse(w[1], out h) ? SbUia.Close(new IntPtr(h)) : "{\"ok\":false,\"code\":\"BAD_WINDOW\"}";
      case "keys": {
        if (w.Length < 3 || !long.TryParse(w[1], out h)) return "{\"ok\":false,\"code\":\"BAD_KEYS\"}";
        var rest = w[2].Split(' ');
        return SbKeys.Post(new IntPtr(h), rest[0], rest.Length > 1 && rest[1] != "-" ? rest[1] : null);
      }
      case "front": {
        if (w.Length < 3 || !long.TryParse(w[1], out h)) return "{\"ok\":false,\"code\":\"BAD_KEYS\"}";
        var rest = w[2].Split(' ');
        return SbFront.Run(new IntPtr(h), rest[0] == "1", rest.Length > 1 && rest[1] != "-" ? rest[1] : "", rest.Length > 2 && rest[2] != "-" ? rest[2] : null);
      }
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
  void s4();
  IUIAElement GetFocusedElement();
  void s6(); void s7(); void s8(); void s9(); void s10(); void s11(); void s12(); void s13(); void s14();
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
  void SetFocus(); // called only by SbFront, with the window already in front by request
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
[ComImport, Guid("0faef453-9208-43ef-bbb2-3b485177864f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAWindow { void Close(); }
[ComImport, Guid("828055ad-355b-4435-86d5-3b51c14a9b1b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIALegacy { void Select(int flags); void DoDefaultAction(); void SetValue([MarshalAs(UnmanagedType.LPWStr)] string v); }

public static class SbUia {
  const int P_ACCEL = 30006, P_ACCESS = 30007, P_PID = 30002, P_TYPE = 30003, P_NAME = 30005, P_FOCUS = 30008, P_ENABLED = 30010, P_AID = 30011, P_PASSWORD = 30019, P_OFFSCREEN = 30022,
    P_HAS_EXPAND = 30028, P_HAS_INVOKE = 30031, P_HAS_SCROLL = 30034, P_HAS_SCROLLITEM = 30035, P_HAS_SELITEM = 30036, P_HAS_TOGGLE = 30041, P_HAS_VALUE = 30043,
    P_VALUE = 30045, P_READONLY = 30046, P_EXPANDSTATE = 30070, P_SELECTED = 30079, P_TOGGLESTATE = 30086, P_HAS_LEGACY = 30090, P_LEGACYVALUE = 30093;
  const int INVOKE = 10000, VALUE = 10002, SCROLL = 10004, EXPAND = 10005, WINDOW = 10009, SELITEM = 10010, TOGGLE = 10015, SCROLLITEM = 10017, LEGACY = 10018;
  static readonly int[] PROPS = { P_ACCEL, P_ACCESS, P_PID, P_TYPE, P_NAME, P_FOCUS, P_ENABLED, P_AID, P_PASSWORD, P_OFFSCREEN, P_HAS_EXPAND, P_HAS_INVOKE, P_HAS_SCROLL, P_HAS_SCROLLITEM, P_HAS_SELITEM, P_HAS_TOGGLE, P_HAS_VALUE, P_VALUE, P_READONLY, P_EXPANDSTATE, P_SELECTED, P_TOGGLESTATE, P_HAS_LEGACY, P_LEGACYVALUE };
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

  // Snapshots: their elements, live, by snapshot id. Oldest dropped after 16. Look-ups for a target
  // or a wait ("look") keep their own 4, so polling never pushes out a snapshot the agent is using.
  static readonly Dictionary<string, List<IUIAElement>> snaps = new Dictionary<string, List<IUIAElement>>();
  static readonly List<string> order = new List<string>();
  static readonly List<string> looks = new List<string>();
  static readonly Random rnd = new Random();
  // Short, so each line of a snapshot costs the model less: "s" + 3 random letters for this run of
  // the helper + a counter. Never reused while the helper runs, and a restart changes the letters.
  const string A36 = "abcdefghijklmnopqrstuvwxyz0123456789";
  static readonly string run = "" + A36[rnd.Next(26)] + A36[rnd.Next(36)] + A36[rnd.Next(36)];
  static int made;
  static string NewId() { int n = ++made; var c = new StringBuilder(); do { c.Insert(0, A36[n % 36]); n /= 36; } while (n > 0); return "s" + run + c; }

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

  public static string Snap(string target, int depth, int max, bool look) {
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
    snaps[id] = list;
    var kept = look ? looks : order; kept.Add(id);
    while (kept.Count > (look ? 4 : 16)) { snaps.Remove(kept[0]); kept.RemoveAt(0); }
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
    // Keyboard ways in: the shortcut (Ctrl+S) and the access key (Alt, then F).
    string accel = S(e.GetCachedPropertyValue(P_ACCEL)), access = S(e.GetCachedPropertyValue(P_ACCESS));
    string ks = (string.IsNullOrEmpty(accel) ? "" : accel) + (!string.IsNullOrEmpty(accel) && !string.IsNullOrEmpty(access) ? ", " : "") + (string.IsNullOrEmpty(access) ? "" : access);
    if (ks.Length > 0) o.Append(",\"keys\":").Append(Q(Cut(ks, 60)));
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
    if (es >= 0 && es != 3) acts.Add(es == 1 ? "collapse" : "expand"); // 3: a leaf, nothing to open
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

  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostClose(IntPtr h, uint m, IntPtr w, IntPtr l);
  // As the window's X button: WindowPattern.Close, else WM_CLOSE. Never forced: an app that asks to
  // save keeps asking, and the answer is the user's.
  public static string Close(IntPtr h) {
    if (!IsWindow(h)) return No("WINDOW_GONE", "That window is gone.");
    if (SbApps.Guarded(h)) return No("PROTECTED", "That window runs above Switchboard's level.");
    string how = "message";
    try {
      var wp = Pattern<IUIAWindow>(Uia().ElementFromHandle(h), WINDOW);
      if (wp != null) { wp.Close(); how = "pattern"; } else PostClose(h, 0x10, IntPtr.Zero, IntPtr.Zero);
    } catch { PostClose(h, 0x10, IntPtr.Zero, IntPtr.Zero); }
    return "{\"ok\":true,\"how\":\"" + how + "\"}";
  }

  /** A ref's own window handle (classic controls have one; WinUI and browser content don't). */
  public static IntPtr HwndOf(string r) {
    string err; var e = Resolve(r, out err);
    try { return e == null ? IntPtr.Zero : e.get_CurrentNativeWindowHandle(); } catch { return IntPtr.Zero; }
  }
  /** Keyboard focus to a ref, for SbFront only: the window is in front already, by request. */
  public static string Focus(string r) {
    string err; var e = Resolve(r, out err);
    if (e == null) return err;
    try { if (B(e.GetCurrentPropertyValue(P_PASSWORD))) return "PASSWORD"; e.SetFocus(); return null; } catch (COMException x) { return (uint)x.ErrorCode == 0x80040201 ? "STALE_REF" : "NOT_FOCUSABLE"; }
  }

  /** The element with keyboard focus is a password field (nothing is typed into one). */
  public static bool FocusIsPassword() {
    try { var f = Uia().GetFocusedElement(); return f != null && B(f.GetCurrentPropertyValue(P_PASSWORD)); } catch { return false; }
  }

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

// ── Keys ──
// A key list from apps.ts: comma-separated tokens, "k<vk>.<mods>" (mods: 1 shift, 2 ctrl, 4 alt) or
// "t<base64 UTF-8 text>".
public static class SbKeyList {
  public struct Tok { public int Vk, Mods; public string Text; }
  public static List<Tok> Parse(string spec) {
    var o = new List<Tok>();
    foreach (var p in (spec ?? "").Split(',')) {
      if (p.Length < 2) continue;
      var t = new Tok();
      if (p[0] == 't') t.Text = Encoding.UTF8.GetString(Convert.FromBase64String(p.Substring(1)));
      else if (p[0] == 'k') { var a = p.Substring(1).Split('.'); t.Vk = int.Parse(a[0]); t.Mods = a.Length > 1 ? int.Parse(a[1]) : 0; }
      else continue;
      o.Add(t);
    }
    return o;
  }
  public static bool Extended(int vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5D || vk == 0x6F || vk == 0x90; }
}

// In the background: posted to the window's focused control, so the user's foreground, focus and
// keyboard stay theirs. Classic Win32 controls take it (edit boxes, dialogs' Tab and Enter); many
// newer apps (WinUI, Chromium) read the real keyboard instead, so it's reported as unverified.
public static class SbKeys {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct GTI { public int cbSize, flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GTI g);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);
  [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  const uint KEYDOWN = 0x100, KEYUP = 0x101, CHAR = 0x102;

  // To the ref's own control when it has a window handle, else to the control with focus in the
  // window's thread (a window that was never activated may have none: then the window itself).
  public static string Post(IntPtr h, string spec, string at) {
    if (!IsWindow(h)) return "{\"ok\":false,\"code\":\"WINDOW_GONE\"}";
    if (SbApps.Guarded(h)) return "{\"ok\":false,\"code\":\"PROTECTED\"}";
    uint pid; uint tid = GetWindowThreadProcessId(h, out pid);
    var g = new GTI(); g.cbSize = Marshal.SizeOf(typeof(GTI));
    IntPtr to = h; string via = "window";
    IntPtr own = at == null ? IntPtr.Zero : SbUia.HwndOf(at);
    if (at != null && own == IntPtr.Zero) return "{\"ok\":false,\"code\":\"NO_CONTROL_WINDOW\"}";
    if (own != IntPtr.Zero && GetAncestor(own, 2) == GetAncestor(h, 2)) { to = own; via = "target"; }
    else if (GetGUIThreadInfo(tid, ref g) && g.hwndFocus != IntPtr.Zero && GetAncestor(g.hwndFocus, 2) == GetAncestor(h, 2)) { to = g.hwndFocus; via = "focus"; }
    var toks = SbKeyList.Parse(spec);
    int n = 0;
    foreach (var t in toks) {
      if (t.Text != null) { foreach (char c in t.Text) { if (!PostMessage(to, CHAR, new IntPtr(c == '\n' ? '\r' : c), new IntPtr(1))) return Fail(n); } n++; continue; }
      if (t.Mods != 0) return "{\"ok\":false,\"code\":\"NEEDS_FRONT\",\"done\":" + n + "}";
      uint scan = MapVirtualKeyW((uint)t.Vk, 0);
      long lp = 1 | (scan << 16) | (SbKeyList.Extended(t.Vk) ? 1L << 24 : 0);
      if (!PostMessage(to, KEYDOWN, new IntPtr(t.Vk), new IntPtr(lp))) return Fail(n);
      if (!PostMessage(to, KEYUP, new IntPtr(t.Vk), new IntPtr(lp | (1L << 30) | (1L << 31)))) return Fail(n);
      n++;
    }
    return "{\"ok\":true,\"delivery\":\"posted\",\"done\":" + n + ",\"to\":\"" + via + "\"}";
  }
  static string Fail(int n) { return "{\"ok\":false,\"code\":\"POST_FAILED\",\"done\":" + n + "}"; }
}

// In front: the only code here that activates a window or sends input, and only for a request that
// says front. Refused while the person is using the computer (input in the last 1.5 s), on a secure
// desktop (UAC, the lock or sign-in screen), into a window above our level, and as text into a
// password field. Stops the moment the foreground leaves the window (the person took over), and
// gives the person's window the foreground back afterwards.
public static class SbFront {
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUT { public uint cbSize, dwTime; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public ushort vk; [FieldOffset(10)] public ushort scan; [FieldOffset(12)] public uint flags; [FieldOffset(16)] public uint time; [FieldOffset(24)] public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w, l; public uint t; public int x, y; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUT li);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr d);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr o, int index, StringBuilder info, int len, out int needed);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern bool PeekMessageW(out MSG m, IntPtr h, uint lo, uint hi, uint remove);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);
  const uint KEYUP = 2, UNICODE = 4, EXTENDED = 1;

  static IntPtr Root(IntPtr h) { return h == IntPtr.Zero ? h : GetAncestor(h, 2); }
  static string No(string code, string extra) { return "{\"ok\":false,\"code\":\"" + code + "\"" + extra + "}"; }

  public static int IdleMs() { var li = new LASTINPUT(); li.cbSize = 8; return GetLastInputInfo(ref li) ? (int)((uint)Environment.TickCount - li.dwTime) : int.MaxValue; }

  static bool InputDesktopIsDefault() {
    IntPtr d = OpenInputDesktop(0, false, 1); // DESKTOP_READOBJECTS
    if (d == IntPtr.Zero) return false;
    try { var b = new StringBuilder(64); int n; return GetUserObjectInformationW(d, 2, b, 128, out n) && b.ToString().Equals("Default", StringComparison.OrdinalIgnoreCase); } finally { CloseDesktop(d); }
  }

  static bool Activate(IntPtr h) {
    MSG m; PeekMessageW(out m, IntPtr.Zero, 0, 0, 0); // a message queue of our own, for AttachThreadInput
    if (IsIconic(h)) ShowWindow(h, 9); // SW_RESTORE
    IntPtr fg = GetForegroundWindow();
    uint pid; uint them = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out pid), me = GetCurrentThreadId();
    bool attached = them != 0 && them != me && AttachThreadInput(me, them, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(me, them, false); }
    for (int i = 0; i < 30 && Root(GetForegroundWindow()) != Root(h); i++) Thread.Sleep(10);
    return Root(GetForegroundWindow()) == Root(h);
  }

  static INPUT Key(int vk, bool up) { var i = new INPUT(); i.type = 1; i.vk = (ushort)vk; i.scan = (ushort)MapVirtualKeyW((uint)vk, 0); i.flags = (up ? KEYUP : 0) | (SbKeyList.Extended(vk) ? EXTENDED : 0); return i; }
  static INPUT Unit(char c, bool up) { var i = new INPUT(); i.type = 1; i.scan = c; i.flags = UNICODE | (up ? KEYUP : 0); return i; }
  static bool Send(List<INPUT> l) { var a = l.ToArray(); return SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))) == a.Length; }

  public static string Run(IntPtr h, bool restore, string spec, string at) {
    if (IntPtr.Size != 8 || Marshal.SizeOf(typeof(INPUT)) != 40) return No("UNSUPPORTED", "");
    if (!IsWindow(h)) return No("WINDOW_GONE", "");
    if (!InputDesktopIsDefault()) return No("SECURE_DESKTOP", "");
    if (SbApps.Guarded(h)) return No("PROTECTED", "");
    if (IsHungAppWindow(h)) return No("NOT_RESPONDING", "");
    int idle = IdleMs();
    if (idle < 1500) return No("USER_ACTIVE", ",\"idleMs\":" + idle);
    var toks = SbKeyList.Parse(spec);
    IntPtr before = GetForegroundWindow();
    bool already = Root(before) == Root(h);
    if (!already && !Activate(h)) return No("FOREGROUND_REFUSED", "");
    int n = 0; string stop = at == null ? null : SbUia.Focus(at);
    foreach (var t in toks) {
      if (stop != null) break;
      if (Root(GetForegroundWindow()) != Root(h)) { stop = "USER_TOOK_OVER"; break; }
      if (t.Text != null && SbUia.FocusIsPassword()) { stop = "PASSWORD"; break; }
      var l = new List<INPUT>();
      if (t.Text != null) {
        foreach (char c in t.Text) { if (c == '\n') { l.Add(Key(0x0D, false)); l.Add(Key(0x0D, true)); } else if (c != '\r') { l.Add(Unit(c, false)); l.Add(Unit(c, true)); } }
      } else {
        if ((t.Mods & 2) != 0) l.Add(Key(0x11, false));
        if ((t.Mods & 4) != 0) l.Add(Key(0x12, false));
        if ((t.Mods & 1) != 0) l.Add(Key(0x10, false));
        l.Add(Key(t.Vk, false)); l.Add(Key(t.Vk, true));
        if ((t.Mods & 1) != 0) l.Add(Key(0x10, true));
        if ((t.Mods & 4) != 0) l.Add(Key(0x12, true));
        if ((t.Mods & 2) != 0) l.Add(Key(0x11, true));
      }
      if (!Send(l)) { stop = "INPUT_BLOCKED"; break; }
      n++;
      Thread.Sleep(15); // let the app take each one before the next, as a fast typist would
    }
    bool gaveBack = false;
    if (restore && !already && before != IntPtr.Zero && IsWindow(before) && Root(GetForegroundWindow()) == Root(h)) { Thread.Sleep(60); gaveBack = Activate(before); }
    return "{\"ok\":" + (stop == null ? "true" : "false") + (stop != null ? ",\"code\":\"" + stop + "\"" : "") + ",\"done\":" + n + ",\"of\":" + toks.Count
      + ",\"activated\":" + (already ? "false" : "true") + ",\"gaveBack\":" + (gaveBack ? "true" : "false") + ",\"before\":" + SbApps.WhoOf(before) + "}";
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
