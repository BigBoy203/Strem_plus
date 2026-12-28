# Installing Strem+ by hand

These are the same files `SETUP.cmd` installs. The setup is quicker, but you can do it all yourself. Had the
older Strem+? [Remove its helper first](../README.md#update-change-or-remove).

1. **Install these first:** [Stremio Enhanced](https://github.com/REVENGE977/stremio-enhanced/releases),
   [Stremio Service](https://www.stremio.com/download-service) and [Node.js](https://nodejs.org)
   (version 22 or newer).
2. **Copy the `Strem+` folder** to where you want it, for example next to your Stremio Enhanced folder.
   Don't put it inside that folder: an update can empty it.
3. **Add the icon's parts:** open the `tray` folder in your copy, type `powershell` in File Explorer's
   address bar, press Enter, and run `npm.cmd install`.
4. **Start it with Windows:** in `tray\scripts`, right-click `install-autostart.ps1` and pick
   **Run with PowerShell**. The green Strem+ icon appears by the clock.
5. **Add the plugins you want:** open Stremio Enhanced, go to **Settings › Enhanced › Plugins › Open
   Plugins Folder**, and drag them in from the `plugins` folder here. Restart Stremio and switch them on.
6. **Finish in Stremio:** on the **Downloads** page (in the sidebar), choose a folder for your videos.
   Then click **⚡ Strem+ desktop shortcut** to make the button. No VPN, or one on your
   router? Turn off "Only download when the VPN is on" on the Downloads page.

| What | What it does |
|---|---|
| `Strem+\helper` | Downloads, and what the Strem+ button does |
| `Strem+\tray` | The icon by the clock and the Discord status |
| `Strem+\ffmpeg` | Sound for Dolby releases, converting downloads |
| `plugins\download-ahead.plugin.js` | DownloadAhead: the Downloads page. Needs the helper |
| `plugins\ai-upscale-badge.plugin.js` | StreamInfoBadges: quality, HDR, sound and seeders on streams |
| `plugins\torrent-stats.plugin.js` | TorrentStats: live speeds in the player (Ctrl+I) |
| `plugins\tidb.plugin.js` | TheIntroDB: skips intros, recaps and credits |

Only want the plugins? Do step 5. All but DownloadAhead work without the rest.

**To remove it:** delete **Strem+** from the desktop and Start menu, and **Strem+ tray** from the
Startup folder (type `shell:startup` in File Explorer). Quit the icon, restart the PC, then delete the
`Strem+` folder and the plugins.
