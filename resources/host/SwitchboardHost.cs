// Switchboard Host: reach this PC's sign-in screen, lock screen and admin (UAC) prompts from
// another device. Windows only.
//
// It is compiled on the user's own PC by the .NET Framework's built-in C# 5 compiler when they turn
// the feature on (see install.ps1), so the source is what ships. Keep it to C# 5: no string
// interpolation, no ?. operator, no expression-bodied members.
//
// One exe, three roles:
//   (no arguments)  The Windows service (LocalSystem, session 0). Serves the sign-in page and its
//                   WebSocket, checks the Tailscale account and the PIN, and keeps a helper running
//                   in whichever session owns the screen.
//   --helper        Started by the service in the console session, as SYSTEM, on the Winlogon desktop.
//                   Follows the input desktop (Winlogon for sign-in, lock and UAC; Default otherwise),
//                   captures it and types on it. Talks to the service over loopback with a secret.
//
// It also closes Windows' own passkey and sign-in dialogs ("Windows Security") for the Switchboard app
// on this PC (/dismiss-credentials). Those dialogs run above normal apps, so the app's remote input
// can't reach them, and they stay open even after the page that asked gives up. Closing one only
// cancels it; nothing is ever approved.
//   --console       The service's work in the foreground, for testing. With --fake-screen it draws a
//                   test pattern instead of capturing, and --dry-input logs input instead of sending it.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace Switchboard.Host
{
  static class Program
  {
    public static bool FakeScreen;
    public static bool DryInput;

    static int Main(string[] args)
    {
      var list = new List<string>(args);
      FakeScreen = list.Contains("--fake-screen");
      DryInput = list.Contains("--dry-input");
      if (list.Count >= 3 && list[0] == "--helper") return Helper.Run(int.Parse(list[1]), list[2]);
      string exeDir = Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);
      if (list.Count > 0 && list[0] == "--console")
      {
        var host = new Host(Arg(list, "--config") ?? Host.ConfigPath, Arg(list, "--web") ?? Path.Combine(exeDir, "web"), false);
        host.Start();
        Console.WriteLine("listening on " + host.Address);
        Thread.Sleep(Timeout.Infinite);
        return 0;
      }
      ServiceBase.Run(new HostService(new Host(Host.ConfigPath, Path.Combine(exeDir, "web"), true)));
      return 0;
    }

    static string Arg(List<string> l, string k)
    {
      int i = l.IndexOf(k);
      return i >= 0 && i + 1 < l.Count ? l[i + 1] : null;
    }
  }

  class HostService : ServiceBase
  {
    readonly Host host;

    public HostService(Host h)
    {
      host = h;
      ServiceName = "SwitchboardHost";
      CanHandleSessionChangeEvent = true;
      CanStop = true;
    }

    protected override void OnStart(string[] args) { host.Start(); }
    protected override void OnStop() { host.Stop(); }
    protected override void OnSessionChange(SessionChangeDescription d) { host.Poke(); }
  }

  // ── The service ─────────────────────────────────────────────────────────────

  class Host
  {
    public static readonly string DataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Switchboard Host");
    public static string ConfigPath { get { return Path.Combine(DataDir, "host.json"); } }
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1 << 20 };

    readonly string configPath;
    readonly string webDir;
    readonly bool asService;
    Dictionary<string, object> cfg;
    volatile bool running;
    TcpListener listener;
    public string Address = "";

    // The helper: one process in the console session, one loopback connection.
    TcpListener helperListener;
    string helperSecret;
    Link helper;
    IntPtr helperProcess = IntPtr.Zero;
    Process helperChild;
    uint helperSession = uint.MaxValue;
    readonly object helperLock = new object();
    readonly AutoResetEvent poke = new AutoResetEvent(false);

    // What the screen shows now.
    public volatile string Desktop = "";
    public volatile bool SignedIn;
    public int ScreenW, ScreenH;
    string lastState = "";

    readonly List<Viewer> viewers = new List<Viewer>();
    readonly AutoResetEvent wantFrame = new AutoResetEvent(false);
    volatile bool captureBusy;
    DateTime lastCapture = DateTime.MinValue;
    // The helper's newest picture, numbered: each viewer gets it once, as soon as it asks (`next`).
    readonly object frameLock = new object();
    byte[] frame;
    long frameSeq;
    /** At most 30 frames a second. */
    const int FrameMs = 33;
    readonly Lockout lockout = new Lockout();

    public Host(string configPath, string webDir, bool asService)
    {
      this.configPath = configPath;
      this.webDir = webDir;
      this.asService = asService;
    }

    public bool Secure { get { return Desktop != "Default"; } }

    public void Start()
    {
      cfg = (Dictionary<string, object>)Json.DeserializeObject(File.ReadAllText(configPath));
      running = true;
      helperSecret = Hex(Random(24));
      helperListener = new TcpListener(IPAddress.Loopback, 0);
      helperListener.Start();
      Background(AcceptHelpers);
      Background(Supervise);
      Background(PumpFrames);
      Background(Listen);
    }

    public void Stop()
    {
      running = false;
      try { if (listener != null) listener.Stop(); } catch { }
      try { helperListener.Stop(); } catch { }
      KillHelper();
    }

    public void Poke() { poke.Set(); }

    static void Background(ThreadStart f)
    {
      var t = new Thread(f);
      t.IsBackground = true;
      t.Start();
    }

    string Str(string k, string fallback)
    {
      object v;
      return cfg.TryGetValue(k, out v) && v is string ? (string)v : fallback;
    }

    int Int(string k, int fallback)
    {
      object v;
      return cfg.TryGetValue(k, out v) && v is int ? (int)v : fallback;
    }

    bool Bool(string k)
    {
      object v;
      return cfg.TryGetValue(k, out v) && v is bool && (bool)v;
    }

    public void Log(string s)
    {
      string line = DateTime.Now.ToString("s") + " " + s;
      if (!asService) { Console.Error.WriteLine(line); return; }
      try
      {
        string f = Path.Combine(DataDir, "host.log");
        if (File.Exists(f) && new FileInfo(f).Length > 1 << 20) File.Copy(f, f + ".1", true);
        if (File.Exists(f) && new FileInfo(f).Length > 1 << 20) File.Delete(f);
        File.AppendAllText(f, line + "\r\n");
      }
      catch { }
    }

    // ── Network ───────────────────────────────────────────────────────────────

    /** Where to listen: loopback behind `tailscale serve`, or this PC's tailnet address. */
    IPAddress BindAddress()
    {
      string bind = Str("bind", "127.0.0.1");
      if (bind != "tailnet") return IPAddress.Parse(bind);
      string ip = Tailscale("ip -4").Trim().Split('\n')[0].Trim();
      IPAddress a;
      return IPAddress.TryParse(ip, out a) ? a : null;
    }

    void Listen()
    {
      // At boot the tailnet address may not exist yet; keep trying.
      while (running)
      {
        try
        {
          IPAddress a = BindAddress();
          if (a == null) { Thread.Sleep(5000); continue; }
          listener = new TcpListener(a, Int("port", 47340));
          listener.Start();
          Address = a + ":" + Int("port", 47340);
          Log("listening on " + Address);
          while (running)
          {
            TcpClient c = listener.AcceptTcpClient();
            Background(delegate { Serve(c); });
          }
        }
        catch (Exception e)
        {
          if (!running) return;
          Log("listen: " + e.Message);
          try { if (listener != null) listener.Stop(); } catch { }
          Thread.Sleep(5000);
        }
      }
    }

    void Serve(TcpClient c)
    {
      try
      {
        c.NoDelay = true;
        NetworkStream s = c.GetStream();
        s.ReadTimeout = 15000;
        Dictionary<string, string> h;
        string path = ReadRequest(s, out h);
        if (path == null) { c.Close(); return; }
        var peer = (IPEndPoint)c.Client.RemoteEndPoint;
        string login = H(h, "tailscale-user-login");
        bool local = IPAddress.IsLoopback(peer.Address) && login == null && H(h, "x-forwarded-for") == null;

        if (path == "/status")
        {
          // Only this PC may ask (the desktop app checks for a secure screen while sharing).
          if (!local) { Respond(s, 403, "text/plain", Encoding.UTF8.GetBytes("Forbidden")); c.Close(); return; }
          Respond(s, 200, "application/json", Encoding.UTF8.GetBytes(Json.Serialize(Status())));
          c.Close();
          return;
        }
        if (path == "/dismiss-credentials")
        {
          // Only the Switchboard app on this PC. A web page can't send this header without asking first
          // (and isn't answered), its Origin gives it away, and a page that rebinds its own name to this
          // PC still says that name in Host.
          string hostName = (H(h, "host") ?? "").ToLowerInvariant();
          bool ours = local && H(h, "origin") == null && H(h, "x-switchboard") == "dismiss" && (hostName.StartsWith("127.0.0.1:") || hostName.StartsWith("localhost:"));
          if (!ours) { Respond(s, 403, "text/plain", Encoding.UTF8.GetBytes("Forbidden")); c.Close(); return; }
          Respond(s, 200, "application/json", Encoding.UTF8.GetBytes(Json.Serialize(DismissCredentials())));
          c.Close();
          return;
        }
        if (path == "/ws" && (H(h, "upgrade") ?? "").ToLowerInvariant() == "websocket")
        {
          string refusal = Refusal(peer, login, local);
          var ws = WebSocket.Accept(s, H(h, "sec-websocket-key"));
          if (ws == null) { c.Close(); return; }
          if (refusal != null)
          {
            ws.SendText(Json.Serialize(new Dictionary<string, object> { { "t", "denied" }, { "message", refusal } }));
            Log("refused " + peer.Address + " (" + (login ?? "no account") + "): " + refusal);
            Thread.Sleep(200);
            c.Close();
            return;
          }
          s.ReadTimeout = Timeout.Infinite;
          new Viewer(this, ws, login ?? peer.Address.ToString()).Run();
          c.Close();
          return;
        }
        string file = path == "/" ? "page.html" : path == "/page.js" ? "page.js" : path == "/inter.woff2" ? "inter.woff2" : path == "/icon.png" ? "icon.png" : null;
        string full = file == null ? null : Path.Combine(webDir, file);
        if (full == null || !File.Exists(full)) { Respond(s, 404, "text/plain", Encoding.UTF8.GetBytes("Not found")); c.Close(); return; }
        string type = file.EndsWith(".html") ? "text/html; charset=utf-8" : file.EndsWith(".js") ? "text/javascript; charset=utf-8" : file.EndsWith(".png") ? "image/png" : "font/woff2";
        Respond(s, 200, type, File.ReadAllBytes(full));
        c.Close();
      }
      catch (Exception e)
      {
        if (!(e is IOException) && !(e is ObjectDisposedException)) Log("serve: " + e.Message);
        try { c.Close(); } catch { }
      }
    }

    /** Why this caller may not connect, or null. Only your own Tailscale account gets as far as the PIN. */
    string Refusal(IPEndPoint peer, string login, bool local)
    {
      string owner = Str("owner", "");
      if (local) return Bool("allowLocal") ? null : "Open this page from another device on your tailnet.";
      if (Str("bind", "127.0.0.1") == "tailnet") login = WhoIs(peer.Address.ToString());
      if (owner.Length == 0) return "This PC doesn't know which Tailscale account owns it. Turn sign-in screen access off and on again in Switchboard.";
      if (login == null) return "Only devices signed in to Tailscale with your account can connect.";
      if (!string.Equals(login, owner, StringComparison.OrdinalIgnoreCase)) return "This PC belongs to another Tailscale account.";
      return null;
    }

    static string H(Dictionary<string, string> h, string k)
    {
      string v;
      return h.TryGetValue(k, out v) ? v : null;
    }

    static string ReadRequest(Stream s, out Dictionary<string, string> headers)
    {
      headers = new Dictionary<string, string>();
      var buf = new List<byte>();
      while (buf.Count < 16384)
      {
        int b = s.ReadByte();
        if (b < 0) return null;
        buf.Add((byte)b);
        int n = buf.Count;
        if (n >= 4 && buf[n - 4] == 13 && buf[n - 3] == 10 && buf[n - 2] == 13 && buf[n - 1] == 10) break;
      }
      string[] lines = Encoding.ASCII.GetString(buf.ToArray()).Split(new[] { "\r\n" }, StringSplitOptions.None);
      string[] first = lines[0].Split(' ');
      if (first.Length < 2 || first[0] != "GET") return null;
      for (int i = 1; i < lines.Length; i++)
      {
        int colon = lines[i].IndexOf(':');
        if (colon > 0) headers[lines[i].Substring(0, colon).Trim().ToLowerInvariant()] = lines[i].Substring(colon + 1).Trim();
      }
      string path = first[1];
      int q = path.IndexOf('?');
      return q >= 0 ? path.Substring(0, q) : path;
    }

    void Respond(Stream s, int code, string type, byte[] body)
    {
      string reason = code == 200 ? "OK" : code == 403 ? "Forbidden" : "Not Found";
      // The page may be shown inside Switchboard (over the remote screen), but nowhere else.
      string csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; " +
        "connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors " + Str("ancestors", "'self'");
      string head = "HTTP/1.1 " + code + " " + reason + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.Length +
        "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: " + csp +
        "\r\nConnection: close\r\n\r\n";
      byte[] hb = Encoding.ASCII.GetBytes(head);
      s.Write(hb, 0, hb.Length);
      s.Write(body, 0, body.Length);
    }

    string Tailscale(string args)
    {
      string exe = Str("tailscale", @"C:\Program Files\Tailscale\tailscale.exe");
      if (!File.Exists(exe)) return "";
      try
      {
        var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true });
        string o = p.StandardOutput.ReadToEnd();
        p.WaitForExit(8000);
        return o;
      }
      catch { return ""; }
    }

    string WhoIs(string ip)
    {
      try
      {
        var j = (Dictionary<string, object>)Json.DeserializeObject(Tailscale("whois --json " + ip));
        var u = (Dictionary<string, object>)j["UserProfile"];
        return u["LoginName"] as string;
      }
      catch { return null; }
    }

    public Dictionary<string, object> Status()
    {
      return new Dictionary<string, object> {
        { "secure", Secure }, { "desktop", Desktop }, { "signedIn", SignedIn }, { "helper", helper != null }, { "version", Str("version", "") }, { "dismiss", true }
      };
    }

    // ── PIN and remembered devices ────────────────────────────────────────────

    /** Seconds until another PIN may be tried. */
    public int PinWait() { return lockout.Wait(); }

    public bool CheckPin(string pin)
    {
      if (pin == null || pin.Length < 6 || pin.Length > 12) { lockout.Fail(); return false; }
      var p = (Dictionary<string, object>)cfg["pin"];
      byte[] salt = Convert.FromBase64String((string)p["salt"]);
      byte[] want = Convert.FromBase64String((string)p["hash"]);
      byte[] got;
      using (var kdf = new Rfc2898DeriveBytes(Encoding.UTF8.GetBytes(pin), salt, (int)p["iter"], HashAlgorithmName.SHA256)) got = kdf.GetBytes(want.Length);
      int diff = 0;
      for (int i = 0; i < want.Length; i++) diff |= want[i] ^ got[i];
      if (diff != 0) { lockout.Fail(); return false; }
      lockout.Success();
      return true;
    }

    readonly object ticketLock = new object();
    string TicketsPath { get { return Path.Combine(Path.GetDirectoryName(configPath), "tickets.json"); } }

    List<object> Tickets()
    {
      try { return new List<object>((object[])Json.DeserializeObject(File.ReadAllText(TicketsPath))); }
      catch { return new List<object>(); }
    }

    public string NewTicket(string device)
    {
      string t = Convert.ToBase64String(Random(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
      lock (ticketLock)
      {
        var list = Tickets();
        list.Insert(0, new Dictionary<string, object> { { "hash", Sha(t) }, { "device", device }, { "at", DateTime.UtcNow.ToString("o") } });
        while (list.Count > 20) list.RemoveAt(list.Count - 1);
        File.WriteAllText(TicketsPath, Json.Serialize(list));
      }
      return t;
    }

    public bool CheckTicket(string t)
    {
      if (string.IsNullOrEmpty(t) || t.Length > 100) return false;
      string h = Sha(t);
      lock (ticketLock)
        foreach (object o in Tickets())
        {
          var d = o as Dictionary<string, object>;
          if (d != null && d["hash"] as string == h) return true;
        }
      return false;
    }

    static string Sha(string s)
    {
      using (var sha = SHA256.Create()) return Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(s)));
    }

    static byte[] Random(int n)
    {
      var b = new byte[n];
      using (var r = RandomNumberGenerator.Create()) r.GetBytes(b);
      return b;
    }

    static string Hex(byte[] b)
    {
      var sb = new StringBuilder();
      foreach (byte x in b) sb.Append(x.ToString("x2"));
      return sb.ToString();
    }

    // ── Viewers and frames ────────────────────────────────────────────────────

    public void Add(Viewer v) { lock (viewers) viewers.Add(v); Log("viewer in: " + v.Who); }
    public void Remove(Viewer v) { lock (viewers) viewers.Remove(v); Log("viewer out: " + v.Who); }
    public void WantFrame() { wantFrame.Set(); }

    public Dictionary<string, object> State()
    {
      return new Dictionary<string, object> {
        { "t", "state" }, { "secure", Secure }, { "desktop", Desktop }, { "signedIn", SignedIn }, { "w", ScreenW }, { "h", ScreenH }, { "ready", helper != null }
      };
    }

    void Broadcast(string json)
    {
      Viewer[] list;
      lock (viewers) list = viewers.ToArray();
      foreach (Viewer v in list) if (v.Authed) v.Send(json);
    }

    /**
     * Frames while anyone watches (asked within the last two seconds), at most 30 a second. The next
     * one is made while the last travels, so a viewer that asks usually has it at once. The helper
     * answers "unchanged" with no picture when the screen hasn't moved, which costs next to nothing.
     */
    void PumpFrames()
    {
      while (running)
      {
        wantFrame.WaitOne(500);
        Viewer[] list;
        lock (viewers) list = viewers.ToArray();
        Viewer lead = null;
        foreach (Viewer v in list) if (v.Authed && (v.Waiting || (DateTime.UtcNow - v.LastAsk).TotalSeconds < 2)) { lead = v; break; }
        Link h = helper;
        // A helper that never answered (it hung, or an old one): ask again rather than wait forever.
        if (captureBusy && (DateTime.UtcNow - lastCapture).TotalSeconds > 5) captureBusy = false;
        if (lead == null || h == null || captureBusy) continue;
        double since = (DateTime.UtcNow - lastCapture).TotalMilliseconds;
        if (since < FrameMs) Thread.Sleep(FrameMs - (int)since);
        captureBusy = true;
        lastCapture = DateTime.UtcNow;
        bool none;
        lock (frameLock) none = frame == null;
        var req = new Dictionary<string, object> { { "w", lead.MaxWidth }, { "q", lead.Quality }, { "f", none } };
        if (!h.Send('C', Encoding.UTF8.GetBytes(Json.Serialize(req)))) captureBusy = false;
      }
    }

    void OnFrame(byte[] jpeg)
    {
      lock (frameLock)
      {
        frame = jpeg;
        frameSeq++;
      }
      captureBusy = false;
      Deliver();
      wantFrame.Set();
    }

    /** The helper looked and nothing changed: look again at the next tick. */
    void OnUnchanged()
    {
      captureBusy = false;
      wantFrame.Set();
    }

    /** The newest frame to every viewer waiting for one it hasn't had. */
    public void Deliver()
    {
      byte[] f;
      long seq;
      lock (frameLock)
      {
        f = frame;
        seq = frameSeq;
      }
      if (f == null) return;
      Viewer[] list;
      lock (viewers) list = viewers.ToArray();
      foreach (Viewer v in list) if (v.Authed) v.Offer(f, seq);
    }

    public void Input(string json)
    {
      Link h = helper;
      if (h != null) h.Send('I', Encoding.UTF8.GetBytes(json));
    }

    readonly object dismissLock = new object();
    readonly AutoResetEvent dismissDone = new AutoResetEvent(false);
    string dismissReply;

    /** Has the helper close Windows' passkey and sign-in dialogs on the normal desktop; what it found and closed. */
    public Dictionary<string, object> DismissCredentials()
    {
      Link h = helper;
      if (h == null) return new Dictionary<string, object> { { "ok", false }, { "error", "helper" } };
      lock (dismissLock)
      {
        dismissDone.Reset();
        dismissReply = null;
        if (!h.Send('D', Encoding.UTF8.GetBytes("{}"))) return new Dictionary<string, object> { { "ok", false }, { "error", "helper" } };
        if (!dismissDone.WaitOne(5000) || dismissReply == null) return new Dictionary<string, object> { { "ok", false }, { "error", "timeout" } };
        var r = (Dictionary<string, object>)Json.DeserializeObject(dismissReply);
        r["ok"] = true;
        Log("credential dialogs: found " + r["found"] + ", closed " + r["closed"] + (r.ContainsKey("reason") ? " (" + r["reason"] + ")" : ""));
        return r;
      }
    }

    /** Ctrl+Alt+Del. Only a service may ask Windows for it, and only when policy allows (install.ps1 sets it). */
    public void SecureAttention()
    {
      if (!asService || Program.DryInput) { Log("input: ctrl+alt+del"); return; }
      try { Native.SendSAS(false); } catch (Exception e) { Log("SendSAS: " + e.Message); }
    }

    // ── The helper ────────────────────────────────────────────────────────────

    void AcceptHelpers()
    {
      while (running)
      {
        try
        {
          TcpClient c = helperListener.AcceptTcpClient();
          c.NoDelay = true;
          var link = new Link(c);
          byte type;
          byte[] body = link.Read(out type);
          if (type != (byte)'H' || body == null || Encoding.UTF8.GetString(body) != helperSecret) { c.Close(); continue; }
          Link old = helper;
          helper = link;
          if (old != null) old.Close();
          captureBusy = false;
          Background(delegate { ReadHelper(link); });
          Log("helper connected");
          wantFrame.Set();
        }
        catch (Exception e)
        {
          if (!running) return;
          Log("helper accept: " + e.Message);
        }
      }
    }

    void ReadHelper(Link link)
    {
      try
      {
        while (running)
        {
          byte type;
          byte[] body = link.Read(out type);
          if (body == null) break;
          if (type == (byte)'F') OnFrame(body);
          else if (type == (byte)'U') OnUnchanged();
          else if (type == (byte)'S')
          {
            var st = (Dictionary<string, object>)Json.DeserializeObject(Encoding.UTF8.GetString(body));
            Desktop = st["desktop"] as string ?? "";
            ScreenW = (int)st["w"];
            ScreenH = (int)st["h"];
            Changed();
          }
          else if (type == (byte)'L') Log("helper: " + Encoding.UTF8.GetString(body));
          else if (type == (byte)'R') { dismissReply = Encoding.UTF8.GetString(body); dismissDone.Set(); }
        }
      }
      catch (Exception e) { Log("helper link: " + e.Message); }
      if (helper == link) { helper = null; captureBusy = false; Changed(); }
      link.Close();
    }

    void Changed()
    {
      string s = Json.Serialize(State());
      if (s == lastState) return;
      lastState = s;
      Broadcast(s);
    }

    /** Keeps one helper running in the session that owns the screen, and notices sign-in and sign-out. */
    void Supervise()
    {
      while (running)
      {
        try
        {
          uint session = asService ? Native.WTSGetActiveConsoleSessionId() : Native.CurrentSession();
          SignedIn = asService ? Native.SessionUser(session).Length > 0 : true;
          bool alive = HelperAlive();
          if (session != 0xFFFFFFFF && (!alive || session != helperSession))
          {
            KillHelper();
            StartHelper(session);
          }
          Changed();
        }
        catch (Exception e) { Log("supervise: " + e.Message); }
        poke.WaitOne(1000);
      }
    }

    bool HelperAlive()
    {
      lock (helperLock)
      {
        if (helperChild != null) return !helperChild.HasExited;
        if (helperProcess == IntPtr.Zero) return false;
        return Native.WaitForSingleObject(helperProcess, 0) == 0x102; // WAIT_TIMEOUT: still running
      }
    }

    void StartHelper(uint session)
    {
      string exe = Process.GetCurrentProcess().MainModule.FileName;
      string args = "--helper " + ((IPEndPoint)helperListener.LocalEndpoint).Port + " " + helperSecret +
        (Program.FakeScreen ? " --fake-screen" : "") + (Program.DryInput ? " --dry-input" : "");
      lock (helperLock)
      {
        helperSession = session;
        if (!asService)
        {
          var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true };
          helperChild = Process.Start(psi);
          return;
        }
        helperProcess = Native.StartInSession(session, "\"" + exe + "\" " + args, @"winsta0\winlogon");
        if (helperProcess == IntPtr.Zero) Log("couldn't start the helper in session " + session + ": " + Marshal.GetLastWin32Error());
        else Log("helper started in session " + session);
      }
    }

    void KillHelper()
    {
      lock (helperLock)
      {
        try { if (helperChild != null && !helperChild.HasExited) helperChild.Kill(); } catch { }
        helperChild = null;
        if (helperProcess != IntPtr.Zero)
        {
          Native.TerminateProcess(helperProcess, 0);
          Native.CloseHandle(helperProcess);
          helperProcess = IntPtr.Zero;
        }
      }
      Link h = helper;
      helper = null;
      if (h != null) h.Close();
    }
  }

  /** After five wrong PINs, wait 30 s, then twice as long after each further miss (up to an hour). */
  class Lockout
  {
    int fails;
    DateTime until = DateTime.MinValue;
    readonly object l = new object();

    public int Wait()
    {
      lock (l) return Math.Max(0, (int)Math.Ceiling((until - DateTime.UtcNow).TotalSeconds));
    }

    public void Fail()
    {
      lock (l)
      {
        fails++;
        if (fails >= 5) until = DateTime.UtcNow.AddSeconds(Math.Min(3600, 30 * Math.Pow(2, fails - 5)));
      }
    }

    public void Success()
    {
      lock (l) { fails = 0; until = DateTime.MinValue; }
    }
  }

  /** One browser watching: PIN first, then frames it asks for one at a time, and its input. */
  class Viewer
  {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1 << 16 };
    readonly Host host;
    readonly WebSocket ws;
    public readonly string Who;
    public volatile bool Authed;
    public volatile bool Waiting;
    public int MaxWidth = 1920;
    public int Quality = 70;
    /** When it last asked for a frame: frames are made ahead only while someone watches. */
    public DateTime LastAsk = DateTime.MinValue;
    /** The number of the last frame it was sent. */
    long sentSeq;
    readonly object offerLock = new object();

    public Viewer(Host h, WebSocket w, string who)
    {
      host = h;
      ws = w;
      Who = who;
    }

    public void Send(string json) { ws.SendText(json); }

    /** Sends frame `seq` if this viewer is waiting and hasn't had it (called by the helper's and its own thread). */
    public void Offer(byte[] jpeg, long seq)
    {
      lock (offerLock)
      {
        if (!Waiting || seq <= sentSeq) return;
        Waiting = false;
        sentSeq = seq;
      }
      ws.SendBinary(jpeg);
    }

    void Reply(params object[] kv)
    {
      var d = new Dictionary<string, object>();
      for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
      Send(Json.Serialize(d));
    }

    void Admit()
    {
      Authed = true;
      Waiting = true;
      LastAsk = DateTime.UtcNow;
      Send(Json.Serialize(host.State()));
      host.Deliver();
      host.WantFrame();
    }

    public void Run()
    {
      host.Add(this);
      try
      {
        while (true)
        {
          string text = ws.ReadText();
          if (text == null) break;
          Dictionary<string, object> m;
          try { m = (Dictionary<string, object>)Json.DeserializeObject(text); } catch { continue; }
          string t = m.ContainsKey("t") ? m["t"] as string : null;
          if (!Authed)
          {
            if (t == "hello")
            {
              if (m.ContainsKey("ticket") && host.CheckTicket(m["ticket"] as string)) { Reply("t", "ok"); Admit(); }
              else Reply("t", "pin", "wait", host.PinWait());
            }
            else if (t == "pin")
            {
              int wait = host.PinWait();
              if (wait > 0) { Reply("t", "pin", "wait", wait, "error", "Too many wrong PINs. Try again in " + wait + " s."); continue; }
              if (host.CheckPin(m.ContainsKey("pin") ? m["pin"] as string : null))
              {
                string device = m.ContainsKey("device") && m["device"] is string ? ((string)m["device"]) : "a device";
                if (device.Length > 60) device = device.Substring(0, 60);
                bool remember = m.ContainsKey("remember") && m["remember"] is bool && (bool)m["remember"];
                Reply("t", "ok", "ticket", remember ? host.NewTicket(device) : null);
                host.Log("PIN accepted from " + Who + " (" + device + ")");
                Admit();
              }
              else
              {
                host.Log("wrong PIN from " + Who);
                int w = host.PinWait();
                Reply("t", "pin", "wait", w, "error", w > 0 ? "Wrong PIN. Try again in " + w + " s." : "Wrong PIN.");
              }
            }
            continue;
          }
          if (t == "next")
          {
            Waiting = true;
            LastAsk = DateTime.UtcNow;
            host.Deliver();
            host.WantFrame();
          }
          else if (t == "view")
          {
            if (m.ContainsKey("w") && m["w"] is int) MaxWidth = Math.Max(320, Math.Min(3840, (int)m["w"]));
            if (m.ContainsKey("q") && m["q"] is int) Quality = Math.Max(30, Math.Min(90, (int)m["q"]));
          }
          else if (t == "in" && m.ContainsKey("e")) host.Input(Json.Serialize(m["e"]));
          else if (t == "sas") host.SecureAttention();
        }
      }
      catch (Exception) { }
      host.Remove(this);
    }
  }

  // ── WebSocket (RFC 6455, just what the page needs) ──────────────────────────

  class WebSocket
  {
    readonly Stream s;
    readonly object writeLock = new object();

    WebSocket(Stream s) { this.s = s; }

    public static WebSocket Accept(Stream s, string key)
    {
      if (string.IsNullOrEmpty(key)) return null;
      string accept;
      using (var sha = SHA1.Create()) accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
      byte[] r = Encoding.ASCII.GetBytes("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
      s.Write(r, 0, r.Length);
      return new WebSocket(s);
    }

    void ReadFull(byte[] b, int n)
    {
      int off = 0;
      while (off < n)
      {
        int got = s.Read(b, off, n - off);
        if (got <= 0) throw new IOException("closed");
        off += got;
      }
    }

    /** The next text message (fragments joined), or null when the socket closed. Binary from the viewer is ignored. */
    public string ReadText()
    {
      var msg = new MemoryStream();
      var head = new byte[2];
      try
      {
        while (true)
        {
          ReadFull(head, 2);
          bool fin = (head[0] & 0x80) != 0;
          int op = head[0] & 0x0f;
          bool masked = (head[1] & 0x80) != 0;
          long len = head[1] & 0x7f;
          if (len == 126) { var b = new byte[2]; ReadFull(b, 2); len = (b[0] << 8) | b[1]; }
          else if (len == 127) { var b = new byte[8]; ReadFull(b, 8); len = 0; for (int i = 0; i < 8; i++) len = (len << 8) | b[i]; }
          if (len > 1 << 20) return null;
          var mask = new byte[4];
          if (masked) ReadFull(mask, 4);
          var data = new byte[len];
          ReadFull(data, (int)len);
          if (masked) for (int i = 0; i < data.Length; i++) data[i] ^= mask[i % 4];
          if (op == 8) return null;
          if (op == 9) { Write(10, data); continue; }
          if (op == 10) continue;
          msg.Write(data, 0, data.Length);
          if (fin)
          {
            if (op == 2) { msg.SetLength(0); continue; }
            return Encoding.UTF8.GetString(msg.ToArray());
          }
        }
      }
      catch (IOException) { return null; }
      catch (ObjectDisposedException) { return null; }
    }

    public void SendText(string t) { Write(1, Encoding.UTF8.GetBytes(t)); }
    public void SendBinary(byte[] b) { Write(2, b); }

    void Write(int op, byte[] data)
    {
      var head = new MemoryStream();
      head.WriteByte((byte)(0x80 | op));
      if (data.Length < 126) head.WriteByte((byte)data.Length);
      else if (data.Length <= 0xffff) { head.WriteByte(126); head.WriteByte((byte)(data.Length >> 8)); head.WriteByte((byte)data.Length); }
      else { head.WriteByte(127); for (int i = 7; i >= 0; i--) head.WriteByte((byte)((long)data.Length >> (8 * i))); }
      lock (writeLock)
      {
        try
        {
          s.Write(head.ToArray(), 0, (int)head.Length);
          s.Write(data, 0, data.Length);
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
      }
    }
  }

  /** Service ↔ helper messages: one type byte, a 4-byte length, the body. */
  class Link
  {
    readonly TcpClient c;
    readonly Stream s;
    readonly object writeLock = new object();

    public Link(TcpClient c)
    {
      this.c = c;
      s = c.GetStream();
    }

    public bool Send(char type, byte[] body)
    {
      var head = new byte[5];
      head[0] = (byte)type;
      BitConverter.GetBytes(body.Length).CopyTo(head, 1);
      lock (writeLock)
      {
        try
        {
          s.Write(head, 0, 5);
          s.Write(body, 0, body.Length);
          return true;
        }
        catch { return false; }
      }
    }

    public byte[] Read(out byte type)
    {
      type = 0;
      var head = new byte[5];
      if (!Full(head, 5)) return null;
      type = head[0];
      int len = BitConverter.ToInt32(head, 1);
      if (len < 0 || len > 64 << 20) return null;
      var body = new byte[len];
      return Full(body, len) ? body : null;
    }

    bool Full(byte[] b, int n)
    {
      int off = 0;
      try
      {
        while (off < n)
        {
          int got = s.Read(b, off, n - off);
          if (got <= 0) return false;
          off += got;
        }
        return true;
      }
      catch { return false; }
    }

    public bool DataWaiting(int microseconds) { return c.Client.Poll(microseconds, SelectMode.SelectRead); }

    public void Close()
    {
      try { c.Close(); } catch { }
    }
  }

  // ── The helper: captures and types on the input desktop ─────────────────────

  static class Helper
  {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    // Each thread is on a desktop of its own choosing (SetThreadDesktop): input and capture follow it apart.
    [ThreadStatic] static IntPtr desk;
    [ThreadStatic] static string deskName;
    static Link link;
    // Capture runs on its own thread, so mouse and keys never wait behind a frame. Only the newest request counts.
    static readonly object askLock = new object();
    static Dictionary<string, object> ask;
    static readonly AutoResetEvent askWake = new AutoResetEvent(false);

    public static int Run(int port, string secret)
    {
      Native.SetProcessDPIAware();
      var c = new TcpClient();
      c.Connect(IPAddress.Loopback, port);
      c.NoDelay = true;
      link = new Link(c);
      link.Send('H', Encoding.UTF8.GetBytes(secret));
      var capture = new Thread(CaptureLoop);
      capture.IsBackground = true;
      capture.Start();
      string lastStatus = "";
      DateTime lastSent = DateTime.MinValue;
      while (true)
      {
        // Every quarter second: which desktop is in front, and how big the screen is.
        if (!link.DataWaiting(250000))
        {
          string st = StatusJson();
          if (st != lastStatus || (DateTime.UtcNow - lastSent).TotalSeconds > 5)
          {
            if (!link.Send('S', Encoding.UTF8.GetBytes(st))) return 0;
            lastStatus = st;
            lastSent = DateTime.UtcNow;
          }
          continue;
        }
        byte type;
        byte[] body = link.Read(out type);
        if (body == null) return 0;
        try
        {
          var m = (Dictionary<string, object>)Json.DeserializeObject(Encoding.UTF8.GetString(body));
          if (type == (byte)'C')
          {
            lock (askLock) ask = m;
            askWake.Set();
          }
          else if (type == (byte)'I') Input(m);
          else if (type == (byte)'D') link.Send('R', Encoding.UTF8.GetBytes(DismissCredentials()));
        }
        catch (Exception e) { link.Send('L', Encoding.UTF8.GetBytes(e.GetType().Name + ": " + e.Message)); }
      }
    }

    /** Moves this thread onto whichever desktop has the keyboard now (Default, or Winlogon for sign-in, lock and UAC). */
    static void Follow()
    {
      IntPtr d = Native.OpenInputDesktop(0, false, 0x10000000); // GENERIC_ALL
      if (d == IntPtr.Zero)
      {
        // Not allowed to open it: outside the service (testing as a user), that means a secure desktop.
        deskName = "Winlogon";
        return;
      }
      string name = Native.DesktopName(d);
      if (name == deskName && desk != IntPtr.Zero) { Native.CloseDesktop(d); return; }
      if (Native.SetThreadDesktop(d))
      {
        if (desk != IntPtr.Zero) Native.CloseDesktop(desk);
        desk = d;
        deskName = name;
      }
      else Native.CloseDesktop(d);
    }

    static string StatusJson()
    {
      Follow();
      int w, h;
      if (Program.FakeScreen) { w = 1600; h = 900; }
      else { w = Native.GetSystemMetrics(78); h = Native.GetSystemMetrics(79); }
      return Json.Serialize(new Dictionary<string, object> { { "desktop", Program.FakeScreen ? (deskName == "Winlogon" ? "Winlogon" : "Default") : deskName }, { "w", w }, { "h", h } });
    }

    /** Takes the newest capture request, answers it with a frame ('F') or "unchanged" ('U'): always one or the other. */
    static void CaptureLoop()
    {
      while (true)
      {
        askWake.WaitOne();
        Dictionary<string, object> m;
        lock (askLock)
        {
          m = ask;
          ask = null;
        }
        if (m == null) continue;
        byte[] jpeg = null;
        try { jpeg = Capture((int)m["w"], (int)m["q"], m.ContainsKey("f") && m["f"] is bool && (bool)m["f"]); }
        catch (Exception e) { Report("capture: " + e.GetType().Name + ": " + e.Message); }
        if (!link.Send(jpeg != null ? 'F' : 'U', jpeg ?? new byte[0])) return;
      }
    }

    // The fast path (Duplication) while it works; GDI when it can't, retried every two seconds.
    static Duplication dup;
    static string dupDesk;
    static DateTime dupRetry = DateTime.MinValue;
    static IntPtr canvas = IntPtr.Zero;
    static int canvasBytes;
    // What the last frame sent was made for: a new width or quality always gets a new frame.
    static int sentWidth = -1, sentQuality = -1;
    static readonly byte[] Unchanged = new byte[0];
    static string lastReport;

    /** Something worth knowing in Host's log, once until it changes. */
    static void Report(string what)
    {
      if (what == lastReport) return;
      lastReport = what;
      link.Send('L', Encoding.UTF8.GetBytes(what));
    }

    /** A JPEG of every monitor at most maxWidth wide, or null when nothing changed since the last one (unless `force`). */
    static byte[] Capture(int maxWidth, int quality, bool force)
    {
      Follow();
      bool same = !force && maxWidth == sentWidth && quality == sentQuality;
      byte[] jpeg = Program.FakeScreen ? null : Fast(maxWidth, quality, same);
      if (jpeg == Unchanged) return null;
      if (jpeg == null) jpeg = Slow(maxWidth, quality);
      sentWidth = maxWidth;
      sentQuality = quality;
      return jpeg;
    }

    /** Through DXGI Desktop Duplication: Unchanged, a frame, or null to use GDI this time. */
    static byte[] Fast(int maxWidth, int quality, bool same)
    {
      // A duplication belongs to the desktop it was opened on: after a switch (UAC, sign-in, lock) open another.
      if (dup != null && dupDesk != deskName) CloseFast();
      if (dup == null)
      {
        if (DateTime.UtcNow < dupRetry) return null;
        string why;
        dup = Duplication.Open(out why);
        if (dup == null)
        {
          dupRetry = DateTime.UtcNow.AddSeconds(2);
          Report("fast capture unavailable on " + (deskName ?? "?") + ", using GDI: " + why);
          return null;
        }
        dupDesk = deskName;
        int need = dup.Width * dup.Height * 4;
        if (canvasBytes < need)
        {
          if (canvas != IntPtr.Zero) Marshal.FreeHGlobal(canvas);
          canvas = Marshal.AllocHGlobal(need);
          canvasBytes = need;
        }
        // Black where no monitor is (monitors of different sizes side by side).
        Native.Zero(canvas, new IntPtr(need));
        same = false;
        Report("fast capture on " + (deskName ?? "?") + ": " + dup.Describe());
      }
      bool changed;
      int hr = dup.Grab(canvas, dup.Width * 4, out changed);
      // A new duplication's first picture isn't in yet: GDI this once.
      if (hr == Duplication.WaitTimeout) return null;
      if (hr != 0)
      {
        // Usually a desktop switch or a mode change (DXGI_ERROR_ACCESS_LOST): the next frame opens a new one.
        Report("fast capture ended: 0x" + hr.ToString("X8"));
        CloseFast();
        return null;
      }
      if (!changed && same) return Unchanged;
      return Frame.Encode(canvas, dup.Width, dup.Height, dup.Width * 4, maxWidth, quality);
    }

    static void CloseFast()
    {
      if (dup != null) dup.Dispose();
      dup = null;
    }

    /** Through GDI: slower (about 70 ms for the copy alone), but it works everywhere, and draws the test screen. */
    static byte[] Slow(int maxWidth, int quality)
    {
      int x = Native.GetSystemMetrics(76), y = Native.GetSystemMetrics(77);
      int w = Native.GetSystemMetrics(78), h = Native.GetSystemMetrics(79);
      if (Program.FakeScreen) { x = 0; y = 0; w = 1600; h = 900; }
      using (var full = new Bitmap(w, h, PixelFormat.Format32bppRgb))
      {
        using (Graphics g = Graphics.FromImage(full))
        {
          if (Program.FakeScreen) TestPattern(g, w, h);
          else
          {
            IntPtr dst = g.GetHdc();
            IntPtr src = Native.GetDC(IntPtr.Zero);
            Native.BitBlt(dst, 0, 0, w, h, src, x, y, 0x00CC0020 | 0x40000000); // SRCCOPY | CAPTUREBLT
            Native.ReleaseDC(IntPtr.Zero, src);
            g.ReleaseHdc(dst);
          }
        }
        BitmapData px = full.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try { return Frame.Encode(px.Scan0, w, h, px.Stride, maxWidth, quality); }
        finally { full.UnlockBits(px); }
      }
    }

    static void TestPattern(Graphics g, int w, int h)
    {
      using (var bg = new LinearGradientBrush(new Rectangle(0, 0, w, h), Color.FromArgb(10, 10, 10), Color.FromArgb(60, 25, 8), 30f)) g.FillRectangle(bg, 0, 0, w, h);
      using (var f = new Font("Segoe UI", 48))
        g.DrawString("Switchboard test screen", f, Brushes.White, 80, 120);
      using (var f = new Font("Segoe UI", 28))
        g.DrawString(DateTime.Now.ToString("HH:mm:ss.f") + "   desktop: " + deskName, f, Brushes.Orange, 80, 220);
    }

    static void Input(Dictionary<string, object> e)
    {
      string k = e["k"] as string;
      if (Program.DryInput) { link.Send('L', Encoding.UTF8.GetBytes("input " + Json.Serialize(e))); return; }
      Follow();
      if (k == "move")
      {
        // 0..1 across the whole virtual screen, all monitors.
        int ax = (int)Math.Round(Num(e["x"]) * 65535), ay = (int)Math.Round(Num(e["y"]) * 65535);
        Native.Mouse(ax, ay, 0x0001 | 0x8000 | 0x4000, 0);
      }
      else if (k == "down" || k == "up")
      {
        int b = (int)e["b"];
        uint flag = b == 2 ? 0x0008u : b == 1 ? 0x0020u : 0x0002u;
        Native.Mouse(0, 0, k == "up" ? flag << 1 : flag, 0);
      }
      else if (k == "wheel")
      {
        int dy = (int)Math.Round(Num(e["dy"])), dx = e.ContainsKey("dx") ? (int)Math.Round(Num(e["dx"])) : 0;
        if (dy != 0) Native.Mouse(0, 0, 0x0800, -dy);
        if (dx != 0) Native.Mouse(0, 0, 0x1000, dx);
      }
      else if (k == "key") Native.Scan((ushort)(int)e["sc"], (bool)e["up"], e.ContainsKey("ext") && (bool)e["ext"]);
      else if (k == "text") Native.Text(e["s"] as string ?? "");
    }

    static double Num(object o) { return Convert.ToDouble(o); }

    /**
     * Windows' passkey and sign-in dialogs (CredentialUIBroker.exe, "Windows Security") on the normal
     * desktop, cancelled: asked to close, then Esc for one that stays and is in front. Nothing else is
     * touched, and nothing on the sign-in, lock or UAC desktop.
     */
    static string DismissCredentials()
    {
      Follow();
      if (deskName != "Default") return Json.Serialize(new Dictionary<string, object> { { "found", 0 }, { "closed", 0 }, { "reason", "secure" } });
      var found = Program.FakeScreen ? new List<IntPtr>() : Native.CredentialDialogs();
      var r = new Dictionary<string, object> { { "found", found.Count }, { "closed", 0 } };
      if (found.Count == 0) return Json.Serialize(r);
      if (Program.DryInput) { link.Send('L', Encoding.UTF8.GetBytes("dismiss: would close " + found.Count)); r["reason"] = "dry"; return Json.Serialize(r); }
      foreach (IntPtr w in found) Native.PostMessage(w, 0x0010, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE
      if (!WaitGone(found, 1500))
        // Still there: Esc is Cancel, sent only while one of them has the keyboard.
        for (int i = 0; i < found.Count && Open(found) > 0; i++)
        {
          IntPtr front = Native.GetForegroundWindow();
          if (!found.Contains(front) || !Native.IsWindowVisible(front)) break;
          Native.Scan(0x01, false, false);
          Native.Scan(0x01, true, false);
          WaitGone(new List<IntPtr> { front }, 1000);
        }
      r["closed"] = found.Count - Open(found);
      return Json.Serialize(r);
    }

    static int Open(List<IntPtr> ws)
    {
      int n = 0;
      foreach (IntPtr w in ws) if (Native.IsWindow(w) && Native.IsWindowVisible(w)) n++;
      return n;
    }

    static bool WaitGone(List<IntPtr> ws, int ms)
    {
      for (int t = 0; t < ms; t += 50)
      {
        if (Open(ws) == 0) return true;
        Thread.Sleep(50);
      }
      return Open(ws) == 0;
    }
  }

  // ── The screen through DXGI Desktop Duplication ─────────────────────────────

  /**
   * Every monitor's picture straight from the graphics card, the way remote desktop apps get it: a few
   * milliseconds a frame where GDI's copy takes about 70, and only when something changed. Only
   * LocalSystem may duplicate the secure desktop (UAC, sign-in, lock), which the helper is. Windows ends
   * a duplication when the desktop switches or the display mode changes (DXGI_ERROR_ACCESS_LOST); the
   * helper then opens another. What it can't do (a rotated monitor, an unusual pixel format, a driver
   * that refuses) falls back to GDI.
   *
   * Plain COM through each interface's table of methods: the slot numbers are from the Windows SDK's
   * dxgi.h, dxgi1_2.h and d3d11.h, in the order the interfaces declare them.
   */
  sealed class Duplication : IDisposable
  {
    const int S_OK = 0;
    public const int WaitTimeout = unchecked((int)0x887A0027); // DXGI_ERROR_WAIT_TIMEOUT
    const int Unsupported = unchecked((int)0x887A0004);        // DXGI_ERROR_UNSUPPORTED
    const int Bgra = 87, BgraSrgb = 91;                          // DXGI_FORMAT_B8G8R8A8_UNORM(_SRGB)

    static Guid IID_IDXGIFactory1 = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
    static Guid IID_IDXGIOutput1 = new Guid("00cddea8-939b-4b83-a340-a685226666cc");
    static Guid IID_ID3D11Texture2D = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");

    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid riid, out IntPtr factory);
    [DllImport("d3d11.dll")]
    static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags, IntPtr levels, uint levelCount, uint sdkVersion, out IntPtr device, out int level, out IntPtr context);

    delegate int EnumFn(IntPtr self, uint index, out IntPtr item);                        // IDXGIFactory1::EnumAdapters1 (12), IDXGIAdapter1::EnumOutputs (7)
    delegate int OutputDescFn(IntPtr self, out OutputDesc desc);                           // IDXGIOutput::GetDesc (7)
    delegate int DuplicateFn(IntPtr self, IntPtr device, out IntPtr duplication);         // IDXGIOutput1::DuplicateOutput (22)
    delegate int AcquireFn(IntPtr self, uint ms, out FrameInfo info, out IntPtr resource); // IDXGIOutputDuplication::AcquireNextFrame (8)
    delegate int ReleaseFrameFn(IntPtr self);                                              // IDXGIOutputDuplication::ReleaseFrame (14)
    delegate void TextureDescFn(IntPtr self, out TextureDesc desc);                        // ID3D11Texture2D::GetDesc (10)
    delegate int CreateTextureFn(IntPtr self, ref TextureDesc desc, IntPtr initial, out IntPtr texture); // ID3D11Device::CreateTexture2D (5)
    delegate void CopyFn(IntPtr self, IntPtr dst, IntPtr src);                             // ID3D11DeviceContext::CopyResource (47)
    delegate int MapFn(IntPtr self, IntPtr resource, uint sub, int type, uint flags, out Mapped mapped); // ID3D11DeviceContext::Map (14)
    delegate void UnmapFn(IntPtr self, IntPtr resource, uint sub);                         // ID3D11DeviceContext::Unmap (15)

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct OutputDesc
    {
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Name;
      public int Left, Top, Right, Bottom;
      public int Attached, Rotation;
      public IntPtr Monitor;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct FrameInfo
    {
      public long LastPresentTime, LastMouseUpdateTime;
      public uint AccumulatedFrames;
      public int RectsCoalesced, ProtectedContentMaskedOut;
      public int PointerX, PointerY, PointerVisible;
      public uint TotalMetadataBufferSize, PointerShapeBufferSize;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct TextureDesc
    {
      public uint Width, Height, MipLevels, ArraySize;
      public int Format;
      public uint SampleCount, SampleQuality;
      public int Usage;
      public uint BindFlags, CpuAccessFlags, MiscFlags;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Mapped { public IntPtr Data; public uint RowPitch, DepthPitch; }

    static T Method<T>(IntPtr com, int slot) where T : class
    {
      IntPtr table = Marshal.ReadIntPtr(com);
      return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(table, slot * IntPtr.Size), typeof(T));
    }

    /** One graphics adapter's Direct3D device, for the monitors it drives. */
    sealed class Gpu
    {
      public IntPtr Device, Context;
      public CreateTextureFn CreateTexture;
      public CopyFn CopyResource;
      public MapFn Map;
      public UnmapFn Unmap;
    }

    /** One monitor: its duplication, where it sits on the virtual screen, and a CPU-readable copy of its picture. */
    sealed class Display
    {
      public Gpu Gpu;
      public IntPtr Dup, Staging;
      public uint StagingW, StagingH;
      public int X, Y, W, H;
      public bool Have;
      public AcquireFn Acquire;
      public ReleaseFrameFn ReleaseFrame;
    }

    readonly List<Gpu> gpus = new List<Gpu>();
    readonly List<Display> monitors = new List<Display>();
    /** The virtual screen, every monitor together, in pixels. */
    public int Left, Top, Width, Height;

    /** Every monitor on the desktop, duplicated; null, and why, when this PC's screen can't be. */
    public static Duplication Open(out string why)
    {
      var d = new Duplication();
      try { why = d.Init(); }
      catch (Exception e) { why = e.GetType().Name + ": " + e.Message; }
      if (why == null) return d;
      d.Dispose();
      return null;
    }

    public string Describe()
    {
      return monitors.Count + " monitor" + (monitors.Count == 1 ? "" : "s") + " on " + gpus.Count + " adapter" + (gpus.Count == 1 ? "" : "s") + ", " + Width + "x" + Height;
    }

    string Init()
    {
      IntPtr factory;
      int hr = CreateDXGIFactory1(ref IID_IDXGIFactory1, out factory);
      if (hr != S_OK) return "CreateDXGIFactory1 " + Hex(hr);
      try
      {
        EnumFn enumAdapters = Method<EnumFn>(factory, 12);
        for (uint a = 0; ; a++)
        {
          IntPtr adapter;
          if (enumAdapters(factory, a, out adapter) != S_OK) break;
          try
          {
            string why = AddAdapter(adapter);
            if (why != null) return why;
          }
          finally { Marshal.Release(adapter); }
        }
      }
      finally { Marshal.Release(factory); }
      if (monitors.Count == 0) return "no monitor to duplicate";
      int right = int.MinValue, bottom = int.MinValue;
      Left = int.MaxValue;
      Top = int.MaxValue;
      foreach (Display m in monitors)
      {
        Left = Math.Min(Left, m.X);
        Top = Math.Min(Top, m.Y);
        right = Math.Max(right, m.X + m.W);
        bottom = Math.Max(bottom, m.Y + m.H);
      }
      Width = right - Left;
      Height = bottom - Top;
      return null;
    }

    /** The monitors an adapter drives. Each needs a device made on that same adapter (hybrid laptops included). */
    string AddAdapter(IntPtr adapter)
    {
      EnumFn enumOutputs = Method<EnumFn>(adapter, 7);
      Gpu gpu = null;
      for (uint o = 0; ; o++)
      {
        IntPtr output;
        if (enumOutputs(adapter, o, out output) != S_OK) break;
        try
        {
          OutputDesc od;
          int hr = Method<OutputDescFn>(output, 7)(output, out od);
          if (hr != S_OK) return "IDXGIOutput::GetDesc " + Hex(hr);
          if (od.Attached == 0) continue;
          // DXGI_MODE_ROTATION_UNSPECIFIED (0) or IDENTITY (1); a turned monitor's picture would need turning too.
          if (od.Rotation > 1) return "a monitor is rotated";
          if (gpu == null)
          {
            gpu = NewGpu(adapter);
            if (gpu == null) return "no Direct3D 11 device on this adapter";
          }
          IntPtr output1;
          hr = Marshal.QueryInterface(output, ref IID_IDXGIOutput1, out output1);
          if (hr != S_OK) return "IDXGIOutput1 " + Hex(hr);
          IntPtr duplication;
          try { hr = Method<DuplicateFn>(output1, 22)(output1, gpu.Device, out duplication); }
          finally { Marshal.Release(output1); }
          if (hr != S_OK) return "DuplicateOutput " + Hex(hr);
          monitors.Add(new Display
          {
            Gpu = gpu,
            Dup = duplication,
            X = od.Left,
            Y = od.Top,
            W = od.Right - od.Left,
            H = od.Bottom - od.Top,
            Acquire = Method<AcquireFn>(duplication, 8),
            ReleaseFrame = Method<ReleaseFrameFn>(duplication, 14)
          });
        }
        finally { Marshal.Release(output); }
      }
      return null;
    }

    Gpu NewGpu(IntPtr adapter)
    {
      IntPtr device, context;
      int level;
      // D3D_DRIVER_TYPE_UNKNOWN (0), as required with an adapter; D3D11_SDK_VERSION is 7.
      if (D3D11CreateDevice(adapter, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, 7, out device, out level, out context) != S_OK) return null;
      var g = new Gpu
      {
        Device = device,
        Context = context,
        CreateTexture = Method<CreateTextureFn>(device, 5),
        CopyResource = Method<CopyFn>(context, 47),
        Map = Method<MapFn>(context, 14),
        Unmap = Method<UnmapFn>(context, 15)
      };
      gpus.Add(g);
      return g;
    }

    /**
     * Brings `canvas` (Width x Height, BGRA, `stride` bytes a row) up to date with every monitor; `changed`
     * says whether anything did. Returns 0, WaitTimeout while a new duplication's first picture isn't in
     * yet, or the error that ended it (DXGI_ERROR_ACCESS_LOST after a desktop switch: open a new one).
     */
    public int Grab(IntPtr canvas, int stride, out bool changed)
    {
      changed = false;
      foreach (Display m in monitors)
      {
        FrameInfo info;
        IntPtr resource;
        // Later frames are taken only if one is ready: no waiting, the screen may simply be still.
        int hr = m.Acquire(m.Dup, m.Have ? 0u : 200u, out info, out resource);
        if (hr == WaitTimeout)
        {
          if (!m.Have) return WaitTimeout;
          continue;
        }
        if (hr != S_OK) return hr;
        try
        {
          // Nothing but the pointer moved (the pointer isn't in the picture: GDI's copy leaves it out too).
          if (info.LastPresentTime == 0 && m.Have) continue;
          hr = Take(m, resource, canvas, stride);
          if (hr != S_OK) return hr;
          m.Have = true;
          changed = true;
        }
        finally
        {
          Marshal.Release(resource);
          m.ReleaseFrame(m.Dup);
        }
      }
      return S_OK;
    }

    /** The monitor's new picture: copied on the graphics card to a texture the CPU can read, then into place on the canvas. */
    int Take(Display m, IntPtr resource, IntPtr canvas, int stride)
    {
      IntPtr texture;
      int hr = Marshal.QueryInterface(resource, ref IID_ID3D11Texture2D, out texture);
      if (hr != S_OK) return hr;
      try
      {
        TextureDesc d;
        Method<TextureDescFn>(texture, 10)(texture, out d);
        if (d.Format != Bgra && d.Format != BgraSrgb) return Unsupported;
        if (m.Staging == IntPtr.Zero || m.StagingW != d.Width || m.StagingH != d.Height)
        {
          if (m.Staging != IntPtr.Zero) Marshal.Release(m.Staging);
          m.Staging = IntPtr.Zero;
          TextureDesc sd = d;
          sd.MipLevels = 1;
          sd.ArraySize = 1;
          sd.SampleCount = 1;
          sd.SampleQuality = 0;
          sd.Usage = 3;                // D3D11_USAGE_STAGING
          sd.BindFlags = 0;
          sd.CpuAccessFlags = 0x20000; // D3D11_CPU_ACCESS_READ
          sd.MiscFlags = 0;
          IntPtr staging;
          hr = m.Gpu.CreateTexture(m.Gpu.Device, ref sd, IntPtr.Zero, out staging);
          if (hr != S_OK) return hr;
          m.Staging = staging;
          m.StagingW = d.Width;
          m.StagingH = d.Height;
        }
        m.Gpu.CopyResource(m.Gpu.Context, m.Staging, texture);
      }
      finally { Marshal.Release(texture); }
      Mapped px;
      hr = m.Gpu.Map(m.Gpu.Context, m.Staging, 0, 1 /* D3D11_MAP_READ */, 0, out px);
      if (hr != S_OK) return hr;
      try
      {
        int w = Math.Min((int)m.StagingW, m.W), h = Math.Min((int)m.StagingH, m.H);
        int ox = m.X - Left, oy = m.Y - Top;
        var row = new IntPtr(w * 4);
        for (int y = 0; y < h; y++) Native.Copy(canvas + (oy + y) * stride + ox * 4, px.Data + y * (int)px.RowPitch, row);
      }
      finally { m.Gpu.Unmap(m.Gpu.Context, m.Staging, 0); }
      return S_OK;
    }

    public void Dispose()
    {
      foreach (Display m in monitors)
      {
        if (m.Staging != IntPtr.Zero) Marshal.Release(m.Staging);
        Marshal.Release(m.Dup);
      }
      monitors.Clear();
      foreach (Gpu g in gpus)
      {
        Marshal.Release(g.Context);
        Marshal.Release(g.Device);
      }
      gpus.Clear();
    }

    static string Hex(int hr) { return "0x" + hr.ToString("X8"); }
  }

  // ── Frames ──────────────────────────────────────────────────────────────────

  /**
   * A BGRA picture to a JPEG at most `maxWidth` wide. It is halved (2x2 average) while still twice too
   * wide, then scaled the rest of the way (bilinear), and made 24-bit on the way: GDI+ encodes that
   * fastest. Its own "high quality" scaling took 120 ms a frame for 2560 to 1920; this takes a few.
   */
  static class Frame
  {
    static ImageCodecInfo codec;
    // Kept between frames: the two halving buffers take turns, and the 24-bit output.
    static IntPtr halfA = IntPtr.Zero, halfB = IntPtr.Zero, output = IntPtr.Zero;
    static int halfABytes, halfBBytes, outputBytes;

    static IntPtr Buffer(ref IntPtr p, ref int bytes, int need)
    {
      if (bytes < need)
      {
        if (p != IntPtr.Zero) Marshal.FreeHGlobal(p);
        p = Marshal.AllocHGlobal(need);
        bytes = need;
      }
      return p;
    }

    public static unsafe byte[] Encode(IntPtr pixels, int w, int h, int stride, int maxWidth, int quality)
    {
      maxWidth = Math.Max(1, maxWidth);
      byte* src = (byte*)pixels;
      bool useA = true;
      while (w >= 2 * maxWidth && h >= 2)
      {
        int hw = w / 2, hh = h / 2, hs = hw * 4;
        byte* dst = (byte*)(useA ? Buffer(ref halfA, ref halfABytes, hs * hh) : Buffer(ref halfB, ref halfBBytes, hs * hh));
        useA = !useA;
        for (int y = 0; y < hh; y++)
        {
          byte* r0 = src + 2 * y * stride;
          byte* r1 = r0 + stride;
          byte* d = dst + y * hs;
          for (int x = 0; x < hw; x++, r0 += 8, r1 += 8, d += 4)
          {
            d[0] = (byte)((r0[0] + r0[4] + r1[0] + r1[4] + 2) >> 2);
            d[1] = (byte)((r0[1] + r0[5] + r1[1] + r1[5] + 2) >> 2);
            d[2] = (byte)((r0[2] + r0[6] + r1[2] + r1[6] + 2) >> 2);
          }
        }
        src = dst;
        w = hw;
        h = hh;
        stride = hs;
      }
      int ow = Math.Min(w, maxWidth);
      int oh = ow == w ? h : Math.Max(1, (int)Math.Round((double)h * ow / w));
      int os = (ow * 3 + 3) & ~3;
      byte* o = (byte*)Buffer(ref output, ref outputBytes, os * oh);
      if (ow == w)
      {
        for (int y = 0; y < h; y++)
        {
          byte* s = src + y * stride;
          byte* d = o + y * os;
          for (int x = 0; x < w; x++, s += 4, d += 3)
          {
            d[0] = s[0];
            d[1] = s[1];
            d[2] = s[2];
          }
        }
      }
      else
      {
        // Bilinear with 8-bit weights, each output pixel centred on its source area.
        var x0 = new int[ow];
        var fx = new int[ow];
        for (int x = 0; x < ow; x++)
        {
          double sx = Math.Max(0, (x + 0.5) * w / ow - 0.5);
          int i = Math.Min((int)sx, w - 2);
          x0[x] = i * 4;
          fx[x] = Math.Min(256, (int)((sx - i) * 256));
        }
        fixed (int* px0 = x0, pfx = fx)
        {
          for (int y = 0; y < oh; y++)
          {
            double sy = Math.Max(0, (y + 0.5) * h / oh - 0.5);
            int j = h < 2 ? 0 : Math.Min((int)sy, h - 2);
            int fy = h < 2 ? 0 : Math.Min(256, (int)((sy - j) * 256)), gy = 256 - fy;
            byte* r0 = src + j * stride;
            byte* r1 = h < 2 ? r0 : r0 + stride;
            byte* d = o + y * os;
            for (int x = 0; x < ow; x++, d += 3)
            {
              byte* a = r0 + px0[x];
              byte* b = r1 + px0[x];
              int f = pfx[x], g = 256 - f;
              // Across first (top and bottom rows), then down.
              int t0 = a[0] * g + a[4] * f, t1 = a[1] * g + a[5] * f, t2 = a[2] * g + a[6] * f;
              int b0 = b[0] * g + b[4] * f, b1 = b[1] * g + b[5] * f, b2 = b[2] * g + b[6] * f;
              d[0] = (byte)((t0 * gy + b0 * fy + 32768) >> 16);
              d[1] = (byte)((t1 * gy + b1 * fy + 32768) >> 16);
              d[2] = (byte)((t2 * gy + b2 * fy + 32768) >> 16);
            }
          }
        }
      }
      using (var bmp = new Bitmap(ow, oh, os, PixelFormat.Format24bppRgb, (IntPtr)o)) return Save(bmp, quality);
    }

    static byte[] Save(Bitmap b, int quality)
    {
      if (codec == null)
        foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") codec = c;
      var p = new EncoderParameters(1);
      p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
      using (var ms = new MemoryStream())
      {
        b.Save(ms, codec, p);
        return ms.ToArray();
      }
    }
  }

  // ── Windows ─────────────────────────────────────────────────────────────────

  static class Native
  {
    [DllImport("kernel32.dll", EntryPoint = "RtlMoveMemory")] public static extern void Copy(IntPtr dst, IntPtr src, IntPtr bytes);
    [DllImport("kernel32.dll", EntryPoint = "RtlZeroMemory")] public static extern void Zero(IntPtr dst, IntPtr bytes);
    [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    [DllImport("kernel32.dll")] static extern bool ProcessIdToSessionId(uint pid, out uint session);
    [DllImport("kernel32.dll")] public static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] public static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode)] static extern bool WTSQuerySessionInformationW(IntPtr server, uint session, int info, out IntPtr buf, out uint bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attrs, int level, int type, out IntPtr dup);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int cls, ref uint value, uint len);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUserW(IntPtr token, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("sas.dll")] public static extern void SendSAS(bool asUser);

    [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] public static extern bool SetThreadDesktop(IntPtr d);
    [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr d);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr o, int index, StringBuilder buf, int len, out int needed);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr w);
    [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr w, IntPtr dc);
    [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int rop);
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

    /** Visible "Windows Security" dialogs of CredentialUIBroker.exe on this thread's desktop. */
    public static List<IntPtr> CredentialDialogs()
    {
      var o = new List<IntPtr>();
      EnumWindows(delegate (IntPtr h, IntPtr l)
      {
        if (!IsWindowVisible(h)) return true;
        var c = new StringBuilder(64);
        GetClassNameW(h, c, 64);
        if (c.ToString() != "Credential Dialog Xaml Host") return true;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        try { if (Process.GetProcessById((int)pid).ProcessName.Equals("CredentialUIBroker", StringComparison.OrdinalIgnoreCase)) o.Add(h); } catch { }
        return true;
      }, IntPtr.Zero);
      return o;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
      public int cb; public string reserved; public string desktop; public string title;
      public int x, y, w, h, xChars, yChars, fill, flags; public short show, reserved2; public IntPtr reserved3, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr process, thread; public uint pid, tid; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

    public static uint CurrentSession()
    {
      uint s;
      ProcessIdToSessionId(GetCurrentProcessId(), out s);
      return s;
    }

    /** Who is signed in to a session ("" at the sign-in screen). */
    public static string SessionUser(uint session)
    {
      IntPtr buf;
      uint bytes;
      if (!WTSQuerySessionInformationW(IntPtr.Zero, session, 5 /* WTSUserName */, out buf, out bytes)) return "";
      string name = Marshal.PtrToStringUni(buf) ?? "";
      WTSFreeMemory(buf);
      return name;
    }

    public static string DesktopName(IntPtr d)
    {
      var sb = new StringBuilder(256);
      int needed;
      return GetUserObjectInformationW(d, 2 /* UOI_NAME */, sb, sb.Capacity * 2, out needed) ? sb.ToString() : "";
    }

    /** Starts a process as SYSTEM in another session (the service's own token, moved there). */
    public static IntPtr StartInSession(uint session, string cmd, string desktop)
    {
      IntPtr token, dup;
      if (!OpenProcessToken(GetCurrentProcess(), 0x000F01FF /* TOKEN_ALL_ACCESS */, out token)) return IntPtr.Zero;
      bool ok = DuplicateTokenEx(token, 0x02000000 /* MAXIMUM_ALLOWED */, IntPtr.Zero, 2 /* SecurityImpersonation */, 1 /* TokenPrimary */, out dup);
      CloseHandle(token);
      if (!ok) return IntPtr.Zero;
      try
      {
        if (!SetTokenInformation(dup, 12 /* TokenSessionId */, ref session, 4)) return IntPtr.Zero;
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.desktop = desktop;
        PROCESS_INFORMATION pi;
        if (!CreateProcessAsUserW(dup, null, cmd, IntPtr.Zero, IntPtr.Zero, false, 0x08000000 /* CREATE_NO_WINDOW */, IntPtr.Zero, null, ref si, out pi)) return IntPtr.Zero;
        CloseHandle(pi.thread);
        return pi.process;
      }
      finally { CloseHandle(dup); }
    }

    static void Send(params INPUT[] i) { SendInput((uint)i.Length, i, Marshal.SizeOf(typeof(INPUT))); }

    public static void Mouse(int dx, int dy, uint flags, int data)
    {
      var i = new INPUT { type = 0 };
      i.u.mi = new MOUSEINPUT { dx = dx, dy = dy, dwFlags = flags, mouseData = unchecked((uint)data) };
      Send(i);
    }

    public static void Scan(ushort sc, bool up, bool ext)
    {
      var i = new INPUT { type = 1 };
      i.u.ki = new KEYBDINPUT { wScan = sc, dwFlags = 8u | (up ? 2u : 0u) | (ext ? 1u : 0u) };
      Send(i);
    }

    public static void Text(string s)
    {
      foreach (char c in s)
      {
        if (c == '\n') { Scan(0x1c, false, false); Scan(0x1c, true, false); continue; }
        var d = new INPUT { type = 1 };
        d.u.ki = new KEYBDINPUT { wScan = c, dwFlags = 4 };
        var u = new INPUT { type = 1 };
        u.u.ki = new KEYBDINPUT { wScan = c, dwFlags = 6 };
        Send(d, u);
      }
    }
  }
}
