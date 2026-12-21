/**
 * C# (5, for the compiler that ships with Windows) shared by the Windows helpers: which window is in
 * front, and whether Windows lets a program at our level send it input.
 *
 * Windows refuses mouse and keyboard input from a program into a window whose process runs at a
 * higher integrity level (UIPI), without an error: `SendInput` counts the events as sent and
 * `SetCursorPos` just returns FALSE. Admin apps run at High (0x3000); Windows' own passkey and
 * credential dialog (CredentialUIBroker.exe, "Windows Security") runs at 0x200A, a step above a
 * normal app's Medium (0x2000), so remote input can't reach it either. Seen on Windows 11 on
 * 2026-12-20: the viewer's cursor froze while that dialog was in front.
 */
export const INTEGRITY_CS = String.raw`
public static class SbIntegrity {
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern System.IntPtr GetForegroundWindow();
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern System.IntPtr GetWindow(System.IntPtr h, uint cmd);
  [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] static extern int GetClassNameW(System.IntPtr h, System.Text.StringBuilder s, int n);
  [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] static extern int GetWindowTextW(System.IntPtr h, System.Text.StringBuilder s, int n);
  [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern System.IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern System.IntPtr GetCurrentProcess();
  [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern bool CloseHandle(System.IntPtr h);
  [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(System.IntPtr p, int flags, System.Text.StringBuilder s, ref int n);
  [System.Runtime.InteropServices.DllImport("advapi32.dll")] static extern bool OpenProcessToken(System.IntPtr p, uint access, out System.IntPtr t);
  [System.Runtime.InteropServices.DllImport("advapi32.dll")] static extern bool GetTokenInformation(System.IntPtr t, int cls, System.IntPtr buf, int n, out int need);
  [System.Runtime.InteropServices.DllImport("advapi32.dll")] static extern System.IntPtr GetSidSubAuthority(System.IntPtr sid, uint i);
  [System.Runtime.InteropServices.DllImport("advapi32.dll")] static extern System.IntPtr GetSidSubAuthorityCount(System.IntPtr sid);

  /** The integrity level's RID (0x2000 Medium, 0x3000 High…), or -1 when Windows won't say (a system process). */
  static int Level(System.IntPtr proc) {
    System.IntPtr t;
    if (!OpenProcessToken(proc, 8, out t)) return -1;
    try {
      int n;
      GetTokenInformation(t, 25, System.IntPtr.Zero, 0, out n);
      if (n <= 0) return -1;
      System.IntPtr b = System.Runtime.InteropServices.Marshal.AllocHGlobal(n);
      try {
        if (!GetTokenInformation(t, 25, b, n, out n)) return -1;
        System.IntPtr sid = System.Runtime.InteropServices.Marshal.ReadIntPtr(b);
        int c = System.Runtime.InteropServices.Marshal.ReadByte(GetSidSubAuthorityCount(sid));
        return System.Runtime.InteropServices.Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(c - 1)));
      } finally { System.Runtime.InteropServices.Marshal.FreeHGlobal(b); }
    } finally { CloseHandle(t); }
  }

  static int selfLevel = int.MinValue;
  public static int Self() { if (selfLevel == int.MinValue) selfLevel = Level(GetCurrentProcess()); return selfLevel; }

  /** A process's level and file name (without .exe); level -1 when it can't be read. */
  public static int Of(uint pid, out string app) {
    app = "";
    System.IntPtr p = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if (p == System.IntPtr.Zero) return -1;
    try {
      var s = new System.Text.StringBuilder(1024); int n = s.Capacity;
      if (QueryFullProcessImageNameW(p, 0, s, ref n)) app = System.IO.Path.GetFileNameWithoutExtension(s.ToString());
      return Level(p);
    } finally { CloseHandle(p); }
  }

  /** JSON string, ASCII only (\u escapes), so the pipe's encoding never matters. */
  public static string Q(string s) {
    var o = new System.Text.StringBuilder("\"");
    foreach (char ch in s ?? "") {
      if (ch == '"' || ch == '\\') { o.Append('\\'); o.Append(ch); }
      else if (ch < 0x20 || ch > 0x7e) o.Append("\\u").Append(((int)ch).ToString("x4"));
      else o.Append(ch);
    }
    return o.Append('"').ToString();
  }

  /**
   * The window in front: {"pid","app","title","cls","il","self","owner"}, where owner is the app of
   * the window it belongs to (a dialog's), or {} when nothing is in front.
   */
  public static string Foreground() {
    System.IntPtr h = GetForegroundWindow();
    if (h == System.IntPtr.Zero) return "{}";
    uint pid; GetWindowThreadProcessId(h, out pid);
    var cls = new System.Text.StringBuilder(256); GetClassNameW(h, cls, 256);
    var title = new System.Text.StringBuilder(256); GetWindowTextW(h, title, 256);
    string app; int il = Of(pid, out app);
    string owner = "";
    System.IntPtr o = GetWindow(h, 4); // GW_OWNER
    if (o != System.IntPtr.Zero) { uint opid; GetWindowThreadProcessId(o, out opid); if (opid != pid) Of(opid, out owner); }
    return "{\"pid\":" + pid + ",\"app\":" + Q(app) + ",\"title\":" + Q(title.ToString()) + ",\"cls\":" + Q(cls.ToString()) + ",\"il\":" + il + ",\"self\":" + Self() + ",\"owner\":" + Q(owner) + "}";
  }
}
`

/** What `SbIntegrity.Foreground()` reports. */
export interface ForegroundInfo {
  pid: number
  app: string
  title: string
  cls: string
  /** Integrity level RID; -1 when Windows won't say. */
  il: number
  /** Ours. */
  self: number
  /** The app whose window this one belongs to (a dialog's), or ''. */
  owner: string
}

/** Why remote input can't reach the window in front, or null when it can. */
export type ProtectedKind = 'passkey' | 'credentials' | 'admin' | 'system'

/** A window remote input can't reach, as the viewer is told about it. */
export interface ProtectedWindow {
  kind: ProtectedKind
  /** The program, e.g. "Windows Security", "Task Manager"'s file name. */
  app: string
  title?: string
  /** The app that asked, for a dialog that belongs to another app's window (Chrome, for a passkey). */
  owner?: string
}

export function parseForeground(json: string): ForegroundInfo | null {
  let j: unknown
  try {
    j = JSON.parse(json)
  } catch {
    return null
  }
  const o = j as Partial<ForegroundInfo>
  if (!o || typeof o.pid !== 'number' || typeof o.il !== 'number' || typeof o.self !== 'number') return null
  const s = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 200) : '')
  return { pid: o.pid, app: s(o.app), title: s(o.title), cls: s(o.cls), il: o.il, self: o.self, owner: s(o.owner) }
}

/**
 * Is the window in front out of our reach, and what is it? Out of reach: its level is above ours, or
 * Windows won't tell us its level (only system processes). Our own level unknown: assume Medium.
 */
export function protectedWindow(fg: ForegroundInfo | null): ProtectedWindow | null {
  if (!fg || !fg.pid) return null
  const self = fg.self > 0 ? fg.self : 0x2000
  if (fg.il >= 0 && fg.il <= self) return null
  const broker = /^credentialuibroker$/i.test(fg.app)
  const title = fg.title || undefined
  const owner = fg.owner || undefined
  if (broker && /credential dialog xaml host/i.test(fg.cls)) return { kind: 'passkey', app: 'Windows Security', title, owner }
  if (broker || /^consent$/i.test(fg.app)) return { kind: 'credentials', app: 'Windows Security', title, owner }
  if (fg.il >= 0x3000 && fg.il < 0x4000) return { kind: 'admin', app: fg.app || 'An app', title, owner }
  return { kind: 'system', app: fg.app || 'A Windows window', title, owner }
}

const KINDS: readonly ProtectedKind[] = ['passkey', 'credentials', 'admin', 'system']

/** A `ProtectedWindow` from another process, with its kind and sizes checked. */
export function cleanGuarded(v: unknown): ProtectedWindow | undefined {
  const o = v as Partial<ProtectedWindow> | null | undefined
  if (!o || typeof o !== 'object' || !KINDS.includes(o.kind as ProtectedKind) || typeof o.app !== 'string') return undefined
  const s = (x: unknown): string | undefined => (typeof x === 'string' && x ? x.slice(0, 120) : undefined)
  const title = s(o.title)
  const owner = s(o.owner)
  return { kind: o.kind as ProtectedKind, app: o.app.slice(0, 80) || 'A window', ...(title ? { title } : {}), ...(owner ? { owner } : {}) }
}
