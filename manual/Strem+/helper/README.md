# The Strem+ helper

A small local program (Node.js, built-ins only, no `npm install`) that the Strem+ plugins and the
Strem+ shortcut rely on. It listens on `127.0.0.1:48760` and runs hidden, started at login by the
Strem+ tray app (and by the shortcut if it isn't running).

Quick check: `http://127.0.0.1:48760/health` returns `{"ok":true,"pid":…}`.

## Its three jobs

| Job | Code | Used by |
|---|---|---|
| **Tracker stats:** seeder and leecher counts from UDP/http trackers (an https page can't ask them itself) | `scrape-helper.mjs` | TorrentStats, StreamInfoBadges |
| **Downloads:** downloading ahead, the "📁 Downloaded" streams, deleting after watching, converting to MP4 | `downloads.mjs` | DownloadAhead, the Strem+ tray app |
| **The Strem+ shortcut:** VPN on and off, the Dolby-fixed streaming server, fullscreen, the Discord status's debug port, finishing downloads after Stremio closes | `vpn.mjs` | the "Strem+" shortcut, DownloadAhead's shortcut window |

## Files

| File | What it is |
|---|---|
| `scrape-helper.mjs` | The program itself: the web server, tracker stats, and it loads the other two. |
| `downloads.mjs` | Downloads (see the comment at its top for every endpoint). |
| `vpn.mjs` | The Strem+ shortcut and the VPN (its settings are listed at its top). |
| `start-hidden.vbs` | Starts the helper with no window, and restarts it if it crashes. |
| `launch-stremio.vbs` | What the "Strem+" shortcut runs. |
| `fullscreen-stremio.ps1` | Makes Stremio fullscreen after the shortcut opens it. |
| `strem-plus-msg.vbs` | Shows a message box for the helper (it has no window of its own). |
| `strem-plus-vpn-ask.ps1` | The question the shortcut asks when the VPN isn't on: try again, continue without it, or cancel. |
| `version.json` | The version of Strem+, and whether looking for updates is switched on. |
| `update.mjs`, `strem-plus-update.ps1` | Looks for a newer Strem+ on GitHub once a day, and gets it when you say so. |
| `patch-fullscreen.mjs` | Makes F11 use the player's own fullscreen (patches Stremio Enhanced; keeps `app.asar.orig`). |
| `strem-plus-vpn.ico`, `strem-plus.ico` | The shortcut's icon: purple when it handles your VPN, green when not. |
| `downloads.json` | Your download list, folder and settings. **Never edit or delete it while the helper runs.** |
| `helper.log` | What it did (VPN, shortcut sessions, restarts). |

The setup window may add two more, if Stremio Enhanced's own updater can't reach the copy you use:

| File | What it is |
|---|---|
| `before-launch.json` | Tells the shortcut to run `update-stremio.ps1` before it opens Stremio. |
| `update-stremio.ps1` | Copies Stremio Enhanced's in-app updates into the copy you use. Logs to `update-stremio.log`. |

## Restarting it

End the `node.exe` that runs `scrape-helper.mjs` (or use **Restart helper** in the Strem+ panel);
`start-hidden.vbs` (or the tray app) starts it again within seconds. Downloads pause for a moment and
carry on. A shortcut session that was running is picked up again about 20 seconds later.
