// configure.mjs <choices.json>: puts the setup window's choices into Strem+'s settings files, keeping
// everything else in them (the download list above all). Run by engine.ps1 with the helper stopped.
import fs from "node:fs";
import path from "node:path";

const c = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const uses = !!c.vpn && c.vpn !== "none" && c.vpn !== "other"; // a VPN app Strem+ switches on and off

function change(file, edit) {
  let cur = {};
  if (fs.existsSync(file)) {
    // A file that can't be read is left alone: it may be somebody's download list.
    try { cur = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { throw new Error(`${file} can't be read, so it was left as it is.`); }
  }
  fs.writeFileSync(file + ".tmp", JSON.stringify(edit(cur), null, 2));
  fs.renameSync(file + ".tmp", file);
}

try {
  change(path.join(c.helper, "downloads.json"), (s) => {
    // The helper throws away a file without items (readState in downloads.mjs).
    const next = { ...s, items: s.items || {}, requireVpn: c.vpn !== "none",
      vpnSetup: { ...s.vpnSetup, app: uses ? c.vpn : "auto", useVpn: uses, debugPort: c.discord !== false, stremioExe: c.stremioExe } };
    if (c.folder) next.folder = path.resolve(c.folder);
    // The helper switches these on in Stremio at the first start (firstRunPlugins in vpn.mjs). Plugins
    // from an earlier setup aren't listed again, so one you turned off stays off.
    const fresh = list(c.plugins).filter((p) => !list(c.had).includes(p));
    if (fresh.length) next.firstRun = { plugins: [...new Set([...(s.firstRun?.plugins || []), ...fresh])] };
    return next;
  });
  // DownloadAhead sends these to the helper each time Stremio opens, so they have to agree.
  if (c.downloader) change(path.join(c.pluginDir, "download-ahead.plugin.json"), (s) => ({ vpnServer: "", ...s, vpnApp: uses ? c.vpn : "auto", requireVpn: c.vpn !== "none" }));
} catch (e) { console.error(e.message); process.exit(1); }
