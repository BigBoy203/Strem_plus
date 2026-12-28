# tray-host.ps1: the Strem+ tray icon (started by src/tray.js; not meant to be run by hand).
# A Windows NotifyIcon, so a LEFT click can open the Strem+ panel and a RIGHT click shows a dark menu
# with rounded corners (the systray2 library used before opened the same plain menu on both clicks).
# It talks to Node over stdin/stdout, one JSON object per line:
#   in:  {type:"icon", path}  {type:"tooltip", text}  {type:"menu", items:[{id,title,kind,bold,enabled,sep,items}]}  {type:"quit"}
#   out: {type:"ready"}  {type:"left", x, y, w, h, scale}  {type:"click", id}
# It quits when stdin closes, so it can't outlive Strem+. Keep this file ASCII: Windows PowerShell 5.1
# reads a file without a byte-order mark as ANSI.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public class StremPlusColors : ProfessionalColorTable {
    public static Color Bg = Color.FromArgb(28, 27, 34), Hover = Color.FromArgb(50, 46, 66), Border = Color.FromArgb(58, 55, 72), Sep = Color.FromArgb(52, 50, 62);
    public override Color ToolStripDropDownBackground { get { return Bg; } }
    public override Color ImageMarginGradientBegin { get { return Bg; } }
    public override Color ImageMarginGradientMiddle { get { return Bg; } }
    public override Color ImageMarginGradientEnd { get { return Bg; } }
    public override Color MenuBorder { get { return Border; } }
    public override Color MenuItemBorder { get { return Hover; } }
    public override Color MenuItemSelected { get { return Hover; } }
    public override Color MenuItemSelectedGradientBegin { get { return Hover; } }
    public override Color MenuItemSelectedGradientEnd { get { return Hover; } }
    public override Color MenuItemPressedGradientBegin { get { return Hover; } }
    public override Color MenuItemPressedGradientEnd { get { return Hover; } }
    public override Color SeparatorDark { get { return Sep; } }
    public override Color SeparatorLight { get { return Bg; } }
}

public class StremPlusRenderer : ToolStripProfessionalRenderer {
    public StremPlusRenderer() : base(new StremPlusColors()) { RoundedEdges = false; }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        string kind = e.Item.Tag as string;
        e.TextColor = kind == "header" ? Color.FromArgb(167, 139, 250) : kind == "status" ? Color.FromArgb(178, 176, 192)
            : e.Item.Enabled ? Color.FromArgb(238, 238, 245) : Color.FromArgb(110, 108, 122);
        base.OnRenderItemText(e);
    }
    protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e) { e.ArrowColor = Color.FromArgb(200, 200, 210); base.OnRenderArrow(e); }
    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e) {
        // Status lines don't light up on hover; buttons get a rounded highlight.
        string kind = e.Item.Tag as string;
        if (!e.Item.Selected || !e.Item.Enabled || kind == "status" || kind == "header") return;
        Rectangle r = new Rectangle(4, 1, e.Item.Width - 8, e.Item.Height - 2);
        using (var path = new GraphicsPath()) {
            int d = 8;
            path.AddArc(r.X, r.Y, d, d, 180, 90); path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); path.AddArc(r.X, r.Bottom - d, d, d, 90, 90); path.CloseFigure();
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (var b = new SolidBrush(StremPlusColors.Hover)) e.Graphics.FillPath(b, path);
        }
    }
}

public static class StremPlusTray {
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int value, int size);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    static NotifyIcon icon;
    static ContextMenuStrip menu;
    static Control sync;
    static JavaScriptSerializer json = new JavaScriptSerializer();
    static Font font = new Font("Segoe UI", 10f), bold = new Font("Segoe UI Semibold", 10.5f);

    static void Send(Dictionary<string, object> o) { try { Console.Out.WriteLine(json.Serialize(o)); Console.Out.Flush(); } catch { } }
    static Dictionary<string, object> D(params object[] kv) { var d = new Dictionary<string, object>(); for (int i = 0; i < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1]; return d; }
    static bool Flag(Dictionary<string, object> it, string k) { return it.ContainsKey(k) && it[k] is bool && (bool)it[k]; }

    // Windows 11 rounds popup corners when asked (DWMWA_WINDOW_CORNER_PREFERENCE = 33, ROUND = 2).
    static void Round(ToolStripDropDown dd) { try { int v = 2; DwmSetWindowAttribute(dd.Handle, 33, ref v, 4); } catch { } }

    static ToolStripItem Build(Dictionary<string, object> it) {
        if (Flag(it, "sep")) return new ToolStripSeparator();
        var mi = new ToolStripMenuItem(it.ContainsKey("title") ? (string)it["title"] : "");
        mi.Font = Flag(it, "bold") ? bold : font;
        mi.Padding = new Padding(6, 5, 6, 5);
        string kind = it.ContainsKey("kind") ? it["kind"] as string : null;
        mi.Tag = kind;
        string id = it.ContainsKey("id") ? (string)it["id"] : null;
        mi.Enabled = kind != null || !it.ContainsKey("enabled") || Flag(it, "enabled");  // status lines are drawn as text
        if (it.ContainsKey("items") && it["items"] is ArrayList) {
            foreach (var sub in (ArrayList)it["items"]) mi.DropDownItems.Add(Build((Dictionary<string, object>)sub));
            mi.DropDown.Renderer = menu.Renderer;
            mi.DropDown.Opened += (s, e) => Round(mi.DropDown);
        } else if (id != null && kind == null) {
            mi.Click += (s, e) => Send(D("type", "click", "id", id));
        }
        return mi;
    }

    static void Handle(string line) {
        Dictionary<string, object> m;
        try { m = json.Deserialize<Dictionary<string, object>>(line); } catch { return; }
        string type = m.ContainsKey("type") ? (string)m["type"] : "";
        if (type == "icon") {
            string p = (string)m["path"];
            if (File.Exists(p)) { var old = icon.Icon; icon.Icon = new Icon(p, SystemInformation.SmallIconSize); if (old != null) old.Dispose(); }
        } else if (type == "tooltip") {
            string t = (string)m["text"]; icon.Text = t.Length > 63 ? t.Substring(0, 60) + "..." : t;  // Windows' limit
        } else if (type == "menu") {
            menu.SuspendLayout();
            menu.Items.Clear();
            foreach (var it in (ArrayList)m["items"]) menu.Items.Add(Build((Dictionary<string, object>)it));
            menu.ResumeLayout();
        } else if (type == "quit") {
            icon.Visible = false; Application.Exit();
        }
    }

    public static void Run(string iconPath) {
        Application.EnableVisualStyles();
        sync = new Control(); sync.CreateControl();
        menu = new ContextMenuStrip();
        menu.Renderer = new StremPlusRenderer();
        menu.ShowImageMargin = false;
        menu.Padding = new Padding(4, 6, 4, 6);
        menu.Opened += (s, e) => Round(menu);
        icon = new NotifyIcon();
        icon.Icon = new Icon(iconPath, SystemInformation.SmallIconSize);
        icon.Text = "Strem+";
        icon.ContextMenuStrip = menu;
        icon.MouseUp += (s, e) => {
            if (e.Button != MouseButtons.Left) return;
            // Windows only lets the process that was just clicked bring a window to the front. The panel's
            // window is started by Node, so pass that right on, or it would open behind other windows.
            AllowSetForegroundWindow(-1);
            Rectangle wa = Screen.FromPoint(Cursor.Position).WorkingArea;
            float scale; using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96f;
            Send(D("type", "left", "x", wa.X, "y", wa.Y, "w", wa.Width, "h", wa.Height, "scale", scale));
        };
        icon.Visible = true;
        var reader = new Thread(() => {
            string line;
            try { while ((line = Console.In.ReadLine()) != null) { string l = line; sync.BeginInvoke((Action)(() => Handle(l))); } } catch { }
            try { sync.BeginInvoke((Action)(() => { icon.Visible = false; Application.Exit(); })); } catch { }
        });
        reader.IsBackground = true; reader.Start();
        Send(D("type", "ready"));
        Application.Run();
        icon.Visible = false; icon.Dispose();
    }
}
'@

[StremPlusTray]::Run($args[0])
