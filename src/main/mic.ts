import { execFile } from 'node:child_process'

/**
 * Change the microphone the whole computer listens with. Claude Code's voice mode, Windows voice
 * typing and everything inside WSL can't be told which one to use: they take the system's. Neither
 * system has a command for it, so each is asked through what it ships with (PowerShell, osascript).
 * Microphones are named as the browser names them, because that's where the picker's list comes from.
 */

/** Windows has no public call for this; `IPolicyConfig` is the one its own Sound settings use. */
const CS = String.raw`
using System;
using System.Runtime.InteropServices;
public static class SbMic {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Devices {}
  [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class Policy {}
  [StructLayout(LayoutKind.Sequential)] struct Key { public Guid id; public int pid; }
  [StructLayout(LayoutKind.Sequential)] struct Value { public ushort type; public ushort a, b, c; public IntPtr p; public IntPtr q; }
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDevices { [PreserveSig] int List(int flow, int states, out IList all); }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IList { [PreserveSig] int Count(out int n); [PreserveSig] int Item(int i, out IDevice d); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDevice { [PreserveSig] int Activate(IntPtr a, int b, IntPtr c, IntPtr d); [PreserveSig] int Store(int mode, out IStore s); [PreserveSig] int Id([MarshalAs(UnmanagedType.LPWStr)] out string id); }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IStore { [PreserveSig] int Count(out int n); [PreserveSig] int At(int i, out Key k); [PreserveSig] int Get(ref Key k, out Value v); }
  [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicy { void m1(); void m2(); void m3(); void m4(); void m5(); void m6(); void m7(); void m8(); void m9(); void m10(); [PreserveSig] int SetDefault([MarshalAs(UnmanagedType.LPWStr)] string id, int role); }
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref Value v);
  static string Name(IDevice d) {
    IStore s; if (d.Store(0, out s) != 0) return "";
    var k = new Key { id = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), pid = 14 };
    Value v; if (s.Get(ref k, out v) != 0) return "";
    var name = v.type == 31 ? Marshal.PtrToStringUni(v.p) : ""; PropVariantClear(ref v); return name;
  }
  public static string Use(string name) {
    IList all; int n, found = 0; string id = null;
    if (((IDevices)new Devices()).List(1, 1, out all) != 0 || all.Count(out n) != 0) return "failed";
    for (int i = 0; i < n; i++) { IDevice d; if (all.Item(i, out d) == 0 && Name(d) == name) { found++; d.Id(out id); } }
    if (found != 1) return found == 0 ? "missing" : "twins";
    var p = (IPolicy)new Policy();
    for (int role = 0; role < 3; role++) if (p.SetDefault(id, role) != 0) return "failed";
    return "ok";
  }
}
`
/** The name comes in through the environment, so nothing in it can be read as a command. */
export const WIN_MIC = `
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
${CS}
'@
[SbMic]::Use($env:SB_MIC)
`

/**
 * Core Audio through osascript, like the temperatures (hub/temps.ts). Its structs and pointers don't
 * survive the script bridge, so each is a few bytes of NSData. Browsers add how a microphone is
 * connected to its name ("AirPods (Bluetooth)"), which Core Audio keeps apart.
 */
export const MAC_MIC = `
ObjC.import('Foundation')
$.NSBundle.bundleWithPath('/System/Library/Frameworks/CoreAudio.framework').load
const P = 'void *', N = 'unsigned int'
ObjC.bindFunction('AudioObjectGetPropertyDataSize', ['int', [N, P, N, P, P]])
ObjC.bindFunction('AudioObjectGetPropertyData', ['int', [N, P, N, P, P, P]])
ObjC.bindFunction('AudioObjectSetPropertyData', ['int', [N, P, N, P, N, P]])
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const code = (s) => s.split('').reduce((n, c) => n * 256 + c.charCodeAt(0), 0)
function data(nums) {
  const b = nums.flatMap((n) => [0, 8, 16, 24].map((k) => (n >>> k) & 255))
  let s = ''
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0)
    s += ABC[(n >> 18) & 63] + ABC[(n >> 12) & 63] + (i + 1 < b.length ? ABC[(n >> 6) & 63] : '=') + (i + 2 < b.length ? ABC[n & 63] : '=')
  }
  return $.NSMutableData.alloc.initWithBase64EncodedStringOptions($(s), 0)
}
function nums(d) {
  const s = ObjC.unwrap(d.base64EncodedStringWithOptions(0)).replace(/=+$/, '')
  const b = []
  let have = 0, n = 0
  for (const c of s) {
    n = ((n << 6) | ABC.indexOf(c)) & 0xffffff
    if ((have += 6) >= 8) b.push((n >> (have -= 8)) & 255)
  }
  return Array.from({ length: b.length >> 2 }, (_, i) => (b[i * 4] | (b[i * 4 + 1] << 8) | (b[i * 4 + 2] << 16) | (b[i * 4 + 3] << 24)) >>> 0)
}
const at = (what, scope) => data([code(what), code(scope), 0])
function get(id, what, scope) {
  const a = at(what, scope), size = data([0])
  if ($.AudioObjectGetPropertyDataSize(id, a.mutableBytes, 0, null, size.mutableBytes) !== 0) return null
  const d = $.NSMutableData.dataWithLength(nums(size)[0])
  return $.AudioObjectGetPropertyData(id, a.mutableBytes, 0, null, size.mutableBytes, d.mutableBytes) === 0 ? d : null
}
function name(id) {
  const d = get(id, 'name', 'inpt')
  return d ? ObjC.unwrap($.NSString.alloc.initWithDataEncoding(d, 4)).replace(/\\0[^]*$/, '') : ''
}
function run() {
  const want = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('SB_MIC'))
  const mics = nums(get(1, 'dev#', 'glob')).filter((id) => { const s = get(id, 'stm#', 'inpt'); return s && s.length > 0 }).map((id) => ({ id, name: name(id) })).filter((m) => m.name)
  const same = mics.filter((m) => m.name === want)
  const hit = same.length ? same : mics.filter((m) => want.startsWith(m.name + ' (') && want.endsWith(')'))
  if (hit.length !== 1) return hit.length ? 'twins' : 'missing'
  return $.AudioObjectSetPropertyData(1, at('dIn ', 'glob').mutableBytes, 0, null, 4, data([hit[0].id]).mutableBytes) === 0 ? 'ok' : 'failed'
}`

/** The command that does it on this system; none on Linux. */
export function micCommand(platform: NodeJS.Platform): { cmd: string; args: string[] } | undefined {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WIN_MIC, 'utf16le').toString('base64')] }
  if (platform === 'darwin') return { cmd: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', MAC_MIC] }
  return undefined
}

/** What went wrong, in words; nothing when it worked. */
export function micAnswer(out: string): string | undefined {
  const a = out.trim()
  if (a === 'ok') return undefined
  if (a === 'missing') return 'That microphone isn’t plugged in any more.'
  if (a === 'twins') return 'Two microphones have this name, so pick it in your sound settings.'
  return 'Couldn’t change it here. Pick it in your sound settings.'
}

/** Make the microphone with this name the one every app uses. Resolves to an error message, if any. */
export function setSystemMic(name: unknown, platform = process.platform): Promise<string | undefined> {
  const c = micCommand(platform)
  if (!c || typeof name !== 'string' || !name || name.length > 300 || name.includes('\0')) return Promise.resolve(micAnswer(''))
  return new Promise((done) => execFile(c.cmd, c.args, { windowsHide: true, timeout: 20_000, env: { ...process.env, SB_MIC: name } }, (_err, out) => done(micAnswer(String(out)))))
}
