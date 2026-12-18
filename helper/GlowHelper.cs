// Glow Helper: makes one part of the screen really brighter.
//
// A laptop has one backlight for the whole screen, so this raises the backlight and
// covers everything except the chosen part with a see-through dark layer that cancels
// out the rise. Nothing is installed: no registry, no services, no admin rights.
//
// Written for the C# 5 compiler that ships with Windows, see build.cmd.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyTitle("Glow Helper")]
[assembly: System.Reflection.AssemblyVersion("0.2.0.0")]

static class Program
{
    [STAThread]
    static void Main()
    {
        bool first;
        using (new Mutex(true, "GlowHelper.SingleInstance", out first))
        {
            if (!first) return;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var helper = new Helper())
            {
                Application.ThreadException += (s, e) => { helper.Dispose(); Environment.Exit(1); };
                AppDomain.CurrentDomain.UnhandledException += (s, e) => helper.Dispose();
                Application.Run(helper);
            }
        }
    }
}

// What to keep bright, in real screen pixels.
class Target
{
    public List<Hole> Holes = new List<Hole>();
    public double Boost; // 0-1, how far to raise the backlight towards its maximum
    public double Dim;   // 0-0.95, extra darkness for everything else
}

struct Hole
{
    public Rectangle Box;
    public int Radius;
}

// ---------- Screen backlight ----------

class Backlight
{
    readonly string note = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "restore-brightness.txt");
    readonly AutoResetEvent wake = new AutoResetEvent(false);
    readonly object gate = new object();
    readonly int[] levels;
    int wanted = -1;
    int applied = -1;
    Action whenRestored;

    public bool Supported { get; private set; }
    public int Original { get; private set; } // -1 while we are not changing anything

    public Backlight()
    {
        Original = -1;
        levels = new int[0];
        try
        {
            using (var found = new ManagementObjectSearcher("root\\wmi", "SELECT * FROM WmiMonitorBrightness WHERE Active=TRUE").Get())
                foreach (ManagementObject screen in found)
                    levels = ((byte[])screen["Level"]).Select(b => (int)b).OrderBy(b => b).ToArray();
        }
        catch (Exception) { }
        Supported = levels.Length > 1;
        RestoreAfterCrash();
        new Thread(Work) { IsBackground = true }.Start();
    }

    // If the program was killed while the screen was raised, put it back on next start.
    void RestoreAfterCrash()
    {
        try
        {
            if (!File.Exists(note)) return;
            var parts = File.ReadAllText(note).Split(' ');
            if (Supported && Math.Abs(Read() - int.Parse(parts[1])) <= 2) Write(int.Parse(parts[0]));
            File.Delete(note);
        }
        catch (Exception) { }
    }

    static int Read()
    {
        using (var found = new ManagementObjectSearcher("root\\wmi", "SELECT * FROM WmiMonitorBrightness WHERE Active=TRUE").Get())
            foreach (ManagementObject screen in found)
                return (byte)screen["CurrentBrightness"];
        return -1;
    }

    static void Write(int level)
    {
        using (var found = new ManagementObjectSearcher("root\\wmi", "SELECT * FROM WmiMonitorBrightnessMethods WHERE Active=TRUE").Get())
            foreach (ManagementObject screen in found)
                screen.InvokeMethod("WmiSetBrightness", new object[] { (uint)0, (byte)level });
    }

    // Returns how much brighter the screen gets, for example 2 for twice the level.
    public double Raise(double boost)
    {
        if (!Supported) return 1;
        lock (gate)
        {
            if (Original < 0) Original = Read();
            whenRestored = null;
            double goal = Original + (100 - Original) * boost;
            int level = levels.OrderBy(l => Math.Abs(l - goal)).First();
            if (level < Original) level = Original;
            if (level != wanted)
            {
                wanted = level;
                wake.Set();
            }
            return level / (double)Math.Max(5, Original);
        }
    }

    public void Restore(Action done)
    {
        lock (gate)
        {
            wanted = -1;
            whenRestored = done;
        }
        wake.Set();
    }

    // Changing the level takes a moment, so it happens away from the interface.
    void Work()
    {
        while (true)
        {
            wake.WaitOne();
            Apply();
        }
    }

    void Apply()
    {
        int level, original;
        lock (gate) { level = wanted; original = Original; }
        try
        {
            if (level < 0) PutBack();
            else if (level != applied)
            {
                File.WriteAllText(note, original + " " + level);
                Write(level);
                applied = level;
            }
        }
        catch (Exception) { }
        Action done = null;
        lock (gate)
        {
            if (wanted < 0) { done = whenRestored; whenRestored = null; }
        }
        if (done != null) done();
    }

    // Screens fade from one level to the next and report the levels in between, which
    // must not be mistaken for someone using the brightness keys.
    int Settled()
    {
        int before = Read();
        for (int i = 0; i < 12 && Math.Abs(before - applied) > 2; i++)
        {
            Thread.Sleep(150);
            int now = Read();
            if (now == before) return now;
            before = now;
        }
        return Math.Abs(before - applied) <= 2 ? applied : before;
    }

    public void PutBack()
    {
        lock (gate)
        {
            if (Original < 0) return;
            if (applied > 0)
            {
                // If the brightness keys were used in the meantime, carry that change over:
                // this is the level at which everything else looks as bright as it does now.
                int level = (int)Math.Round(Original * Settled() / (double)applied);
                Write(levels.OrderBy(l => Math.Abs(l - level)).First());
            }
            applied = -1;
            wanted = -1;
            Original = -1;
            File.Delete(note);
        }
    }
}

// ---------- Dark layer ----------

class Overlay : Form
{
    string last = "";
    int sinceRaised;

    public Overlay()
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        BackColor = Color.Black;
        Opacity = 0;
        Text = "Glow Helper layer";
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams
    {
        get
        {
            var p = base.CreateParams;
            // Layered, click-through, no taskbar button, never takes focus, always on top.
            p.ExStyle |= 0x80000 | 0x20 | 0x80 | 0x8000000 | 0x8;
            return p;
        }
    }

    public void Cover(List<Hole> holes, double darkness)
    {
        var screen = Screen.FromRectangle(holes[0].Box).Bounds;
        string state = screen + "|" + darkness.ToString("0.000") + "|"
            + string.Join(";", holes.Select(h => h.Box + "," + h.Radius));
        if (state != last)
        {
            last = state;
            if (Bounds != screen) Bounds = screen;
            var region = new Region(new Rectangle(Point.Empty, screen.Size));
            foreach (var hole in holes)
            {
                var box = hole.Box;
                box.Offset(-screen.X, -screen.Y);
                int d = Math.Min(hole.Radius * 2, Math.Min(box.Width, box.Height));
                if (d < 4) { region.Exclude(box); continue; }
                using (var path = new GraphicsPath())
                {
                    path.AddArc(box.Left, box.Top, d, d, 180, 90);
                    path.AddArc(box.Right - d, box.Top, d, d, 270, 90);
                    path.AddArc(box.Right - d, box.Bottom - d, d, d, 0, 90);
                    path.AddArc(box.Left, box.Bottom - d, d, d, 90, 90);
                    path.CloseFigure();
                    region.Exclude(path);
                }
            }
            var old = Region;
            Region = region;
            if (old != null) old.Dispose();
            Opacity = darkness;
        }
        if (!Visible) { Show(); sinceRaised = 0; }
        // The taskbar also likes to be on top, so ask again now and then.
        if (sinceRaised-- <= 0)
        {
            sinceRaised = 15;
            Native.SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
        }
    }

    public void Uncover()
    {
        last = "";
        Hide();
    }
}

// ---------- The program ----------

class Helper : ApplicationContext
{
    readonly Overlay overlay = new Overlay();
    readonly Backlight backlight = new Backlight();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly System.Windows.Forms.Timer clock = new System.Windows.Forms.Timer { Interval = 33 };
    readonly Panel panel;
    readonly HotKey hotKey;
    readonly Server server;

    // Chosen by hand: either a fixed box or a window to follow.
    Rectangle chosenBox;
    IntPtr chosenWindow;

    bool on;
    bool disposed;
    int lostSince;

    public Helper()
    {
        var handle = overlay.Handle; // create it now so other threads can post to it
        panel = new Panel(this);
        server = new Server(overlay, Wake);
        server.Backlight = backlight.Supported;
        clock.Tick += (s, e) => Tick();
        hotKey = new HotKey(ToggleByHand);

        var menu = new ContextMenuStrip();
        menu.Items.Add("Select an area or window\tCtrl+Alt+G", null, (s, e) => Pick());
        menu.Items.Add("Turn off", null, (s, e) => ClearChoice());
        menu.Items.Add("Settings", null, (s, e) => panel.Open());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit", null, (s, e) => ExitThread());
        tray.ContextMenuStrip = menu;
        tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        tray.Text = "Glow Helper";
        tray.Visible = true;
        tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) panel.Open(); };

        SystemEvents.SessionEnding += OnSessionEnding;
    }

    public bool BacklightSupported { get { return backlight.Supported; } }
    public string Status
    {
        get
        {
            if (chosenWindow != IntPtr.Zero) return "Following the window you picked";
            if (!chosenBox.IsEmpty) return "Brightening the area you drew";
            if (on) return "Following the video in your browser";
            return server.Failed ? "Glow can't connect: is another copy running?" : "Ready";
        }
    }

    void OnSessionEnding(object sender, SessionEndingEventArgs e) { Dispose(true); }

    // ---------- Choosing by hand ----------

    void ToggleByHand()
    {
        if (chosenWindow != IntPtr.Zero || !chosenBox.IsEmpty) ClearChoice();
        else Pick();
    }

    public void Pick()
    {
        if (Picker.IsOpen) return;
        ClearChoice();
        using (var picker = new Picker())
        {
            if (picker.ShowDialog() != DialogResult.OK) return;
            chosenWindow = picker.Window;
            chosenBox = picker.Box;
        }
        Wake();
    }

    public void ClearChoice()
    {
        chosenWindow = IntPtr.Zero;
        chosenBox = Rectangle.Empty;
        Wake();
    }

    public void Wake() { if (!disposed) clock.Start(); }

    // ---------- Keeping the layer in place ----------

    Target FindTarget()
    {
        if (chosenWindow != IntPtr.Zero)
        {
            if (!Native.IsWindow(chosenWindow)) { chosenWindow = IntPtr.Zero; return null; }
            if (Native.IsIconic(chosenWindow) || !Native.IsWindowVisible(chosenWindow)) return null;
            return ByHand(Native.FrameOf(chosenWindow));
        }
        if (!chosenBox.IsEmpty) return ByHand(chosenBox);
        return server.FindTarget();
    }

    Target ByHand(Rectangle box)
    {
        return new Target
        {
            Boost = panel.Boost,
            Dim = panel.Dim,
            Holes = new List<Hole> { new Hole { Box = box } },
        };
    }

    void Tick()
    {
        var target = FindTarget();
        if (target != null)
        {
            lostSince = 0;
            on = true;
            double rise = backlight.Raise(target.Boost);
            // Light on screen follows roughly the 2.2 power of the pixel value, so this
            // is how far to darken the rest for it to look the way it did before.
            double keep = Math.Pow(1 / rise, 1 / 2.2) * (1 - target.Dim);
            if (!backlight.Supported) keep *= 1 - 0.6 * target.Boost;
            overlay.Cover(target.Holes, Math.Min(0.97, 1 - keep));
            return;
        }
        if (!on)
        {
            if (!server.HasRequest && chosenWindow == IntPtr.Zero) clock.Stop();
            return;
        }
        // Wait a moment first, so going fullscreen does not flash.
        if (lostSince == 0) lostSince = Environment.TickCount;
        else if (Environment.TickCount - lostSince > 300) TurnOff();
    }

    void TurnOff()
    {
        on = false;
        lostSince = 0;
        // Lower the light first and only then lift the layer, again to avoid a flash.
        backlight.Restore(() => Post(() => { if (!on) overlay.Uncover(); }));
    }

    void Post(Action action)
    {
        try { overlay.BeginInvoke(action); }
        catch (InvalidOperationException) { }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposed) return;
        disposed = true;
        try { backlight.PutBack(); }
        catch (Exception) { }
        SystemEvents.SessionEnding -= OnSessionEnding;
        clock.Stop();
        tray.Visible = false;
        tray.Dispose();
        server.Stop();
        hotKey.DestroyHandle();
        overlay.Hide();
        base.Dispose(disposing);
    }
}

class HotKey : NativeWindow
{
    readonly Action pressed;

    public HotKey(Action pressed)
    {
        this.pressed = pressed;
        CreateHandle(new CreateParams());
        Native.RegisterHotKey(Handle, 1, 0x1 | 0x2 | 0x4000, (uint)Keys.G); // Ctrl+Alt+G
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x312) pressed();
        base.WndProc(ref m);
    }
}

// ---------- Talking to the browser extension ----------

// Listens on this computer only, and only answers the Glow extension.
class Server
{
    const string Address = "http://localhost:47615/";
    const string Extension = "chrome-extension://hifcmphbkdggofmpibbjekdjlmlhhagb";

    class Request
    {
        public WebSocket From;
        public Size View; // size of the web page area in screen pixels
        public List<float[]> Rects = new List<float[]>();
        public double Boost, Dim;
        public int At;
    }

    readonly HttpListener listener = new HttpListener();
    readonly Control ui;
    readonly Action wake;
    Request request;
    IntPtr page;
    bool? reported;

    public bool Backlight;
    public bool Failed { get; private set; }
    public bool HasRequest { get { return request != null; } }

    public Server(Control ui, Action wake)
    {
        this.ui = ui;
        this.wake = wake;
        listener.Prefixes.Add(Address);
        try { listener.Start(); }
        catch (HttpListenerException) { Failed = true; return; }
        Task.Run((Func<Task>)Accept);
    }

    public void Stop()
    {
        try { listener.Abort(); }
        catch (ObjectDisposedException) { }
    }

    async Task Accept()
    {
        while (listener.IsListening)
        {
            HttpListenerContext context;
            try { context = await listener.GetContextAsync(); }
            catch (Exception) { return; }
            if (!context.Request.IsLocal || !context.Request.IsWebSocketRequest
                || context.Request.Headers["Origin"] != Extension)
            {
                context.Response.StatusCode = 403;
                context.Response.Close();
                continue;
            }
            var ignored = Serve(context);
        }
    }

    async Task Serve(HttpListenerContext context)
    {
        WebSocket socket = null;
        try
        {
            socket = (await context.AcceptWebSocketAsync(null)).WebSocket;
            await Send(socket, false);
            var buffer = new byte[16384];
            while (true)
            {
                int length = 0;
                WebSocketReceiveResult part;
                do
                {
                    part = await socket.ReceiveAsync(
                        new ArraySegment<byte>(buffer, length, buffer.Length - length), CancellationToken.None);
                    length += part.Count;
                    if (part.MessageType == WebSocketMessageType.Close || length == buffer.Length) return;
                } while (!part.EndOfMessage);
                var text = Encoding.UTF8.GetString(buffer, 0, length);
                if (text == "ping") continue;
                var next = Parse(text, socket);
                ui.BeginInvoke((Action)(() => Take(next, socket)));
            }
        }
        catch (Exception) { }
        finally
        {
            try { ui.BeginInvoke((Action)(() => Take(null, socket))); }
            catch (InvalidOperationException) { }
            if (socket != null) socket.Dispose();
        }
    }

    // Anything that is not a sensible request counts as "nothing to brighten".
    static Request Parse(string text, WebSocket from)
    {
        try
        {
            var data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
            if (data == null || !data.ContainsKey("rects")) return null;
            var view = Numbers(data["view"]);
            var result = new Request
            {
                From = from,
                View = new Size((int)Math.Round(view[0]), (int)Math.Round(view[1])),
                Boost = Clamp(Convert.ToDouble(data["boost"]) / 100, 0, 1),
                Dim = Clamp(Convert.ToDouble(data["dim"]) / 100, 0, 0.95),
                At = Environment.TickCount,
            };
            foreach (var rect in ((System.Collections.ArrayList)data["rects"]).Cast<object>().Take(20))
            {
                var r = Numbers(rect);
                if (r.Length == 5 && r.All(n => Math.Abs(n) < 100000) && r[2] > 0 && r[3] > 0) result.Rects.Add(r);
            }
            return result.Rects.Count > 0 ? result : null;
        }
        catch (Exception) { return null; }
    }

    static float[] Numbers(object list)
    {
        return ((System.Collections.ArrayList)list).Cast<object>().Select(n => Convert.ToSingle(n)).ToArray();
    }

    static double Clamp(double value, double min, double max)
    {
        return Math.Min(max, Math.Max(min, value));
    }

    void Take(Request next, WebSocket from)
    {
        if (next == null)
        {
            if (request == null || request.From != from) return;
            request = null;
        }
        else
        {
            if (request == null || request.From != from) reported = null;
            request = next;
        }
        wake();
    }

    static Task Send(WebSocket socket, bool active, bool backlight)
    {
        var text = new JavaScriptSerializer().Serialize(new { active = active, backlight = backlight });
        return socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(text)),
            WebSocketMessageType.Text, true, CancellationToken.None);
    }

    Task Send(WebSocket socket, bool active) { return Send(socket, active, Backlight); }

    public Target FindTarget()
    {
        if (request == null) return null;
        // The page checks in every few seconds. Silence means it is gone.
        if (Environment.TickCount - request.At > 15000) { request = null; return null; }

        if (!IsPage(page, request.View)) page = FindPage(request.View);
        bool found = page != IntPtr.Zero;
        if (reported != found)
        {
            reported = found;
            Send(request.From, found).ContinueWith(t => { var seen = t.Exception; });
        }
        if (!found) return null;

        var area = Native.RectOf(page);
        var target = new Target { Boost = request.Boost, Dim = request.Dim };
        foreach (var r in request.Rects)
        {
            var box = Rectangle.Round(new RectangleF(area.X + r[0], area.Y + r[1], r[2], r[3]));
            box.Intersect(area);
            if (box.Width > 0 && box.Height > 0) target.Holes.Add(new Hole { Box = box, Radius = (int)r[4] });
        }
        return target.Holes.Count > 0 ? target : null;
    }

    static bool IsPage(IntPtr window, Size view)
    {
        if (window == IntPtr.Zero || !Native.IsWindow(window) || !Native.IsWindowVisible(window)) return false;
        if (Native.IsIconic(Native.GetAncestor(window, 2))) return false;
        var size = Native.RectOf(window).Size;
        return Math.Abs(size.Width - view.Width) <= 3 && Math.Abs(size.Height - view.Height) <= 3;
    }

    // Chrome and Edge keep a child window exactly where the web page is. Windows are
    // listed front to back, so the first one of the right size is the visible one.
    static IntPtr FindPage(Size view)
    {
        var found = IntPtr.Zero;
        Native.EnumWindows((top, x) =>
        {
            if (!Native.IsWindowVisible(top) || Native.ClassOf(top) != "Chrome_WidgetWin_1") return true;
            Native.EnumChildWindows(top, (child, y) =>
            {
                if (Native.ClassOf(child) != "Chrome_RenderWidgetHostHWND" || !IsPage(child, view)) return true;
                found = child;
                return false;
            }, IntPtr.Zero);
            return found == IntPtr.Zero;
        }, IntPtr.Zero);
        return found;
    }
}

// ---------- Selecting an area or window ----------

class Picker : Form
{
    public static bool IsOpen;
    public Rectangle Box { get; private set; }
    public IntPtr Window { get; private set; }

    readonly Rectangle desktop = SystemInformation.VirtualScreen;
    Point start;
    bool dragging;
    Rectangle shown;
    IntPtr hovered;

    public Picker()
    {
        IsOpen = true;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = desktop;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        KeyPreview = true;
        BackColor = Color.Black;
        Opacity = 0.55;
        Cursor = Cursors.Cross;
        Text = "Glow Helper: select";
        Shown += (s, e) => Activate();
        FormClosed += (s, e) => IsOpen = false;
    }

    protected override void OnKeyDown(KeyEventArgs e)
    {
        if (e.KeyCode == Keys.Escape) DialogResult = DialogResult.Cancel;
        base.OnKeyDown(e);
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) { DialogResult = DialogResult.Cancel; return; }
        start = e.Location;
        dragging = true;
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (dragging && Moved(e.Location)) Outline(Between(start, e.Location));
        else if (!dragging)
        {
            hovered = WindowAt(PointToScreen(e.Location));
            var frame = hovered == IntPtr.Zero ? Rectangle.Empty : Native.FrameOf(hovered);
            if (!frame.IsEmpty) frame.Offset(-desktop.X, -desktop.Y);
            Outline(frame);
        }
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        if (!dragging) return;
        dragging = false;
        if (Moved(e.Location))
        {
            var box = Between(start, e.Location);
            if (box.Width < 24 || box.Height < 24) return;
            box.Offset(desktop.X, desktop.Y);
            Box = box;
        }
        else if (hovered != IntPtr.Zero) Window = hovered;
        else return;
        DialogResult = DialogResult.OK;
    }

    bool Moved(Point p) { return Math.Abs(p.X - start.X) + Math.Abs(p.Y - start.Y) > 6; }

    static Rectangle Between(Point a, Point b)
    {
        return Rectangle.FromLTRB(Math.Min(a.X, b.X), Math.Min(a.Y, b.Y), Math.Max(a.X, b.X), Math.Max(a.Y, b.Y));
    }

    void Outline(Rectangle box)
    {
        if (box == shown) return;
        shown = box;
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (!shown.IsEmpty)
        {
            using (var fill = new SolidBrush(Color.FromArgb(90, 90, 90))) e.Graphics.FillRectangle(fill, shown);
            using (var pen = new Pen(Color.FromArgb(255, 201, 77), 4)) e.Graphics.DrawRectangle(pen, Rectangle.Inflate(shown, -2, -2));
        }
        using (var font = new Font("Segoe UI", 16, FontStyle.Bold))
            TextRenderer.DrawText(e.Graphics, "Drag a box, or click a window. Esc to cancel.", font,
                new Rectangle(0, 40, Width, 50), Color.White, TextFormatFlags.HorizontalCenter);
    }

    IntPtr WindowAt(Point p)
    {
        var found = IntPtr.Zero;
        Native.EnumWindows((window, x) =>
        {
            if (window == Handle || !Native.IsWindowVisible(window) || Native.IsIconic(window) || Native.IsCloaked(window)) return true;
            if (!Native.FrameOf(window).Contains(p)) return true;
            var name = Native.ClassOf(window);
            if (name == "Progman" || name == "WorkerW" || name == "Shell_TrayWnd") return false;
            if ((Native.GetWindowLong(window, -20) & 0x20) != 0) return true; // click-through layers
            found = window;
            return false;
        }, IntPtr.Zero);
        return found;
    }
}

// ---------- Small settings window ----------

class Panel : Form
{
    readonly TrackBar boost = Slider(60);
    readonly TrackBar dim = Slider(0);
    readonly Label status = new Label { AutoSize = true, ForeColor = Color.Silver, Margin = new Padding(3, 0, 3, 10) };
    readonly Helper helper;

    public double Boost { get { return boost.Value / 100.0; } }
    public double Dim { get { return Math.Min(0.95, dim.Value / 100.0); } }

    static TrackBar Slider(int value)
    {
        return new TrackBar { Maximum = 100, TickStyle = TickStyle.None, SmallChange = 5, LargeChange = 10, Width = 260, Value = value };
    }

    public Panel(Helper helper)
    {
        this.helper = helper;
        Text = "Glow Helper";
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = new Font("Segoe UI", 9);
        BackColor = Color.FromArgb(29, 28, 26);
        ForeColor = Color.FromArgb(244, 241, 234);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        ShowInTaskbar = false;
        TopMost = true;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        StartPosition = FormStartPosition.Manual;

        var rows = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Padding = new Padding(12) };
        rows.Controls.Add(status);
        rows.Controls.Add(new Label { Text = helper.BacklightSupported ? "Real brightness" : "Contrast with the rest (this screen's light can't be changed)", AutoSize = true });
        rows.Controls.Add(boost);
        rows.Controls.Add(new Label { Text = "Darken everything else", AutoSize = true });
        rows.Controls.Add(dim);
        rows.Controls.Add(Command("Select an area or window", () => { Hide(); helper.Pick(); }));
        rows.Controls.Add(Command("Turn off", helper.ClearChoice));
        Controls.Add(rows);
        foreach (var slider in new[] { boost, dim }) slider.ValueChanged += (s, e) => helper.Wake();
        var refresh = new System.Windows.Forms.Timer { Interval = 300 };
        refresh.Tick += (s, e) => status.Text = helper.Status;
        VisibleChanged += (s, e) => { refresh.Enabled = Visible; status.Text = helper.Status; };
    }

    static Button Command(string text, Action run)
    {
        var button = new Button { Text = text, Width = 260, Height = 32, FlatStyle = FlatStyle.Flat };
        button.FlatAppearance.BorderColor = Color.FromArgb(74, 71, 66);
        button.Click += (s, e) => run();
        return button;
    }

    public void Open()
    {
        var area = Screen.PrimaryScreen.WorkingArea;
        Show();
        Location = new Point(area.Right - Width - 12, area.Bottom - Height - 12);
        Activate();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
        base.OnFormClosing(e);
    }
}

// ---------- Windows functions ----------

static class Native
{
    public delegate bool EnumProc(IntPtr window, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr data);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr data);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint kind);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT value, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);

    public static string ClassOf(IntPtr window)
    {
        var name = new StringBuilder(128);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    public static Rectangle RectOf(IntPtr window)
    {
        RECT r;
        GetWindowRect(window, out r);
        return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
    }

    // The window as you see it, without its invisible resize border.
    public static Rectangle FrameOf(IntPtr window)
    {
        RECT r;
        if (DwmGetWindowAttribute(window, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) return RectOf(window);
        return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
    }

    public static bool IsCloaked(IntPtr window)
    {
        int cloaked;
        return DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked != 0;
    }
}
