// update.mjs: which version of Strem+ this is, and getting a newer one (the small text under
// the title of DownloadAhead's Downloads page). strem-plus-update.ps1 does the work.
//   GET  /update/state   { version, updates, latest, checkedAt, busy, error, byHand }   looks for a newer one once a day
//   POST /update/check   look now
//   POST /update/run     download it and open its setup window, which installs it
// With "updates": false in version.json nothing is looked up: the page and the setup window only show the version.
// byHand: not put here by the setup window (no install.json), so there are no choices to install it
// with: /update/run opens the download page instead.
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";

const PAGE = "https://github.com/BigBoy203/Strem_plus/releases/latest";
const DAY = 24 * 3600_000;

export function createUpdate({ here }) {
  const about = () => { try { const v = JSON.parse(fs.readFileSync(path.join(here, "version.json"), "utf8")); return { version: String(v.version || ""), updates: v.updates === true }; } catch { return { version: "", updates: false }; } };
  const s = { latest: "", checkedAt: 0, busy: "", error: "" };
  const state = () => ({ ...s, ...about(), byHand: !fs.existsSync(path.join(here, "..", "install.json")) });
  function work(what, timeout) {
    return new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "strem-plus-update.ps1"), "-Do", what],
      { windowsHide: true, timeout }, (err, out) => { try { resolve(JSON.parse(String(out).trim().split("\n").pop())); } catch { resolve({ error: "That didn't work. Try again later." }); } }));
  }
  async function check() {
    if (s.busy) return;
    s.busy = "checking"; s.error = "";
    const r = await work("check", 40_000);
    s.busy = ""; s.checkedAt = Date.now(); s.error = r.error || ""; if (!r.error) s.latest = r.latest || "";
  }
  async function run() {
    if (s.busy) return;
    if (state().byHand) { spawn("explorer.exe", [PAGE], { detached: true, stdio: "ignore" }).on("error", () => {}).unref(); return; }
    s.busy = "updating"; s.error = "";
    const r = await work("run", 20 * 60_000);
    s.busy = r.error ? "" : "installing"; s.error = r.error || "";
    if (!r.error) setTimeout(() => { if (s.busy === "installing") s.busy = ""; }, 5 * 60_000).unref(); // its window was closed without installing
  }
  return {
    async handle(p, method, send) {
      if (!about().updates) return p === "/update/state" ? send(200, state()) : send(400, { error: "Updates aren't available yet." });
      if (p === "/update/state" && method === "GET") { if (Date.now() - s.checkedAt > DAY) check(); return send(200, state()); }
      if (p === "/update/check" && method === "POST") { await check(); return send(200, state()); }
      if (p === "/update/run" && method === "POST") { run(); return send(200, state()); }
      send(404, { error: "not found" });
    },
  };
}
