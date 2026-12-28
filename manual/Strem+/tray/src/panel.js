// The Strem+ panel: what you get when you LEFT-click the tray icon. A small web page
// (src/panel.html) served by Strem+ on http://127.0.0.1:48758 and shown in a browser "app" window
// (no tabs or address bar): Microsoft Edge if it's installed, else Google Chrome. It uses its own
// profile in .panel-profile\ so it never touches your normal browser.
//
// The page reads /api/state every 2 s (downloads from the helper, what's playing on the PC or the
// TV) and sends /api/action for its buttons. Every call must carry the key that's built into the
// page for this run, and the Host must be 127.0.0.1:<port>, so other web pages can't read it or
// click its buttons.
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import { config } from "./config.js";
import { log } from "./log.js";

const W = 420, H = 680; // window size in screen points

function findBrowser() {
  const local = process.env.LOCALAPPDATA || "", pf = process.env.ProgramFiles || "C:\\Program Files", pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const candidates = [config.panelBrowser,
    join(pf86, "Microsoft\\Edge\\Application\\msedge.exe"), join(pf, "Microsoft\\Edge\\Application\\msedge.exe"),
    join(pf, "Google\\Chrome\\Application\\chrome.exe"), join(pf86, "Google\\Chrome\\Application\\chrome.exe"), join(local, "Google\\Chrome\\Application\\chrome.exe"),
    join(pf, "BraveSoftware\\Brave-Browser\\Application\\brave.exe")].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

// Run one expression in Stremio's page over its debug port (used to open the Download Streams tab).
async function stremioEval(expression) {
  const list = await (await fetch("http://127.0.0.1:9222/json", { signal: AbortSignal.timeout(3000) })).json();
  const page = list.find((t) => t.type === "page" && /web\.stremio\.com/.test(t.url));
  if (!page) throw new Error("Stremio's page isn't open");
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    const t = setTimeout(() => { ws.terminate(); reject(new Error("no answer")); }, 5000);
    ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })));
    ws.on("message", (m) => { const d = JSON.parse(m); if (d.id === 1) { clearTimeout(t); ws.close(); resolve(d.result?.result?.value); } });
    ws.on("error", (e) => { clearTimeout(t); reject(e); });
  });
}

export function createPanel({ root, stremplus, getNow }) {
  const port = Number(config.panelPort) || 48758;
  const token = crypto.randomBytes(18).toString("hex");
  let closedAt = 0, listening = false;

  const actions = {
    pause: () => stremplus.setPaused(true),
    resume: () => stremplus.setPaused(false),
    pauseOff: () => stremplus.pauseAndVpnOff(),
    newServer: () => stremplus.newVpnServer(),
    openStremio: () => stremplus.openStremio(),
    openFolder: () => stremplus.openDownloads(),
    restartHelper: () => stremplus.restartHelper(),
    helperLog: () => stremplus.openHelperLog(),
    // Bring Stremio up (the Strem+ shortcut focuses it, or opens it with the VPN), then open its Downloads
    // page on the Download Streams tab.
    openStreams: async () => {
      stremplus.openStremio();
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        try {
          const ok = await stremioEval(`(async () => { const nav = document.querySelector(".da-nav"); if (!nav) return false;
            if (!document.getElementById("dlahead-page")) nav.click();
            await new Promise((r) => setTimeout(r, 400)); document.querySelector('.dp-tab[data-kind="streams"]')?.click(); return true; })()`);
          if (ok) return;
        } catch (_) {}
      }
    },
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const send = (code, body, type = "application/json; charset=utf-8") => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    if (req.headers.host !== `127.0.0.1:${port}`) return send(403, { error: "forbidden" });
    try {
      if (u.pathname === "/panel" && req.method === "GET") {
        const html = (await readFile(join(root, "src", "panel.html"), "utf8")).replace("__TOKEN__", token);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
          "content-security-policy": "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'" });
        return res.end(html);
      }
      if (u.pathname === "/favicon.ico") return send(200, await readFile(join(root, "assets", "stremplus.ico")), "image/x-icon");
      if (u.searchParams.get("t") !== token) return send(403, { error: "forbidden" });
      if (u.pathname === "/api/state" && req.method === "GET") return send(200, { ...stremplus.snapshot(), now: getNow() });
      if (u.pathname === "/api/closed" && req.method === "POST") { closedAt = Date.now(); return send(200, { ok: true }); }
      if (u.pathname === "/api/action" && req.method === "POST") {
        const action = u.searchParams.get("a");
        if (!actions[action]) return send(404, { error: "unknown action" });
        await actions[action]();
        return send(200, { ok: true });
      }
      send(404, { error: "not found" });
    } catch (err) { send(500, { error: err.message }); }
  });
  server.on("error", (err) => log.warn(`Panel server: ${err.message}`));
  server.listen(port, "127.0.0.1", () => { listening = true; log.debug(`Panel on http://127.0.0.1:${port}/panel`); });

  return {
    // From a left click on the tray (with the screen's working area), or "Open the Strem+ panel".
    open(where) {
      if (Date.now() - closedAt < 600) return; // this click is the one that just closed it (it closes when it loses focus)
      if (!listening) return log.warn("The panel server isn't running.");
      const browser = findBrowser();
      if (!browser) return log.warn('No Edge or Chrome found for the panel (set "panelBrowser" in config.json).');
      // Bottom-right, just above the taskbar. The working area comes in real pixels; the window flags take screen points.
      const s = where?.scale || 1;
      const x = where ? Math.round((where.x + where.w) / s - W - 12) : 200, y = where ? Math.round((where.y + where.h) / s - H - 12) : 100;
      spawn(browser, [`--app=http://127.0.0.1:${port}/panel?t=${token}`, `--user-data-dir=${join(root, ".panel-profile")}`,
        `--window-size=${W},${H}`, `--window-position=${x},${y}`, "--no-first-run", "--no-default-browser-check",
        "--disable-extensions", "--disable-sync", "--disable-features=Translate,MediaRouter,OptimizationHints"],
        { detached: true, stdio: "ignore" }).on("error", (err) => log.warn(`Panel: ${err.message}`)).unref();
    },
    stop() { try { server.close(); } catch (_) {} },
  };
}
