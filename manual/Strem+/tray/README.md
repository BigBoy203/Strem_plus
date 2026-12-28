# Strem+ (the tray app and your Discord status)

A small background app for Windows (Node.js) that sits by the clock as the green **Strem+** icon.
It starts with Windows and does three things:

1. **Your Discord status.** While you watch, the line under your name reads
   **"Watching King of the Hill"**, or **"Watching King of the Hill (on TV)"** when it's playing on
   your TV. Clicking it shows the episode, the poster, the quality and a progress bar. Paused shows
   as paused; close Stremio and it disappears.
2. **Keeps the Strem+ helper running** (downloads, tracker stats, the Strem+ shortcut), and starts it again
   if it ever stops.
3. **The tray icon:** green normally, blue while Stremio plays on your TV, with a small badge while
   downloading (⬇), paused (⏸) or when something needs a look (!).
   - **Left-click:** the Strem+ panel (what's playing, downloads, up next, pause/resume, open Stremio).
   - **Right-click:** a short menu. While a VPN app that Strem+ can control is on, it also has **Pause downloads and turn off
     the VPN** and **Switch to a new VPN server** (for a server gone stale: downloads stuck at 0).
     Resume turns everything back on. The panel has the same two buttons.
   - A pop-up when a download finishes.

## What you need

- **Node.js 22 or newer** (the setup adds it if you don't have it)
- **The Discord desktop app**, running and signed in (the browser version can't show a status)
- **Stremio Enhanced**, signed in, opened with the **Strem+ shortcut** (it opens Stremio with the
  debug port this app reads; set it up from the green button on DownloadAhead's Downloads page)

## Two switches that live elsewhere

Both are in the **Strem+ desktop shortcut** window (green button, Downloads page in Stremio):

- **Use my Strem+ Discord status.** On: this app shows your status, and Stremio Enhanced's own
  Discord status is kept off (greyed out in its Settings › About) so they don't clash. Off: this app
  leaves Discord alone.
- **Keep the Strem+ icon in my taskbar.** Off: the app closes once Stremio is closed and nothing is
  downloading, and the shortcut starts it again next time.

## Setup (a new PC)

`SETUP.cmd` in the Strem+ repo does all of this. By hand:

1. In this folder, run `npm install`.
2. *Optional:* use **your own Discord app** instead of the one that comes with it (it gives the status its name): <https://discord.com/developers/applications>
   › **New Application**, name it `Stremio` (the bold header on your status card), copy the
   **Application ID** into `config.json` as `discordClientId`.
3. **Start it with Windows:** right-click `scripts\install-autostart.ps1` › **Run with PowerShell**. It puts a
   shortcut called `Strem+ tray` in your Startup folder (`shell:startup`).

## How the status is read

- **Live (normal):** Stremio Enhanced opened with its debug port (`127.0.0.1:9222`, this PC only).
  The app reads the player every 2 seconds, so changes show within a couple of seconds.
- **Slow backup:** without the debug port it reads your Stremio library online instead, which lags
  1–2 minutes and can't tell paused from stopped. Open Stremio with the Strem+ shortcut to avoid it.
- **On your TV:** Stremio on a TV signed into the same account is read from your library online, so
  it appears about 1–1.5 minutes after you press play. It shows while Stremio on the PC is closed or
  not playing; the PC's own playback always wins.

## Settings (`config.json`)

Changes apply right away, except `discordClientId`, which needs a restart.

| Setting | Default | What it does |
|---|---|---|
| `discordClientId` | Strem+'s | The Discord app the status belongs to. |
| `showQuality` | `true` | Show the stream quality, e.g. `1080p`. |
| `showBrowsing` | `true` | When you're not watching, show "Browsing Stremio". |
| `showImdbButton` | `true` | A **View on IMDb** button on the card. |
| `showStremioButton` | `true` | An **Open in Stremio** button on the card. |
| `smallImageUrl` | Stremio logo | The small badge image. Empty for none. |
| `posterSize` | `medium` | `small`, `medium` or `large`. |
| `showTv` | `true` | Show Stremio playing on a TV with the same account. |
| `tvLabel` | `on TV` | The words in brackets for TV playback, e.g. `on the living room TV`. |
| `pollIntervalMs` | `15000` | Slow backup and TV: how often to check your library (ms). |
| `staleSeconds` | `150` | Slow backup and TV: no progress for this long = paused. |
| `pausedMaxSeconds` | `180` | Slow backup and TV: how long a paused title keeps showing. |
| `showTray` | `true` | Show the tray icon. |
| `stremPlus` | `true` | The downloads side (helper, icon badges, pop-ups). `false` = Discord status only. |
| `notify` | `true` | Pop-ups when downloads finish. |
| `helperDir`, `stremioExe` | the normal folders | Where the helper and Stremio Enhanced are, if you moved them. |

## If the status stops updating

- **Discord itself can stop answering** (every update times out, so the status runs
  minutes behind). Quit Discord fully (right-click its tray icon › Quit Discord) and open
  it again.
- Check Stremio was opened with the Strem+ shortcut (otherwise it's in slow backup mode).
- Run it by hand to see what it's doing: quit Strem+ from its menu, then in this folder
  `set DEBUG=1` and `node src\index.js`.

## Stop or remove

- **Stop:** right-click the Strem+ icon › **Quit**.
- **Stop it starting with Windows:** delete `Strem+ tray.lnk` from your Startup folder (`shell:startup`).
