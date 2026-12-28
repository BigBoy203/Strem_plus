# Strem+

Download ahead, stream badges, a sound fix and a one-click start for
[Stremio Enhanced](https://github.com/REVENGE977/stremio-enhanced) on Windows. One setup window installs it all.

https://github.com/user-attachments/assets/953a6581-8502-4163-b447-3ce0689d7fc8

> **Windows only.** Strem+ doesn't work on Mac, Linux or phones. The VPN button has only been tested with **NordVPN**. Mullvad, Private Internet Access, Windscribe and ExpressVPN should work too, so please [tell us](https://github.com/BigBoy203/Strem_plus/issues) if yours doesn't.

![The Downloads page in Stremio](docs/downloads.jpg)

- ⬇️ **Download ahead:** save episodes and movies to your PC and watch them with no buffering
- 🏷️ **Badges on every stream:** quality, HDR, sound, seeders, and a warning for AI-upscaled ones
- ⚡ **One button:** opens Stremio with everything ready. If you use a VPN, it can turn it on first and off after
- 🔊 **Sound fix:** videos with Dolby sound no longer play silent
- 📊 **Live speeds** while you watch, and ⏭️ **skip intros** (by TheIntroDB)
- 🎮 **Discord status:** "Watching …" under your name

You choose which of these you want.

---

## Install

**You need** Windows 10 or 11 and a free Stremio account. The setup gets everything else: up to about 330 MB
if you don't have Stremio Enhanced yet.

1. **[Download Strem+](https://github.com/BigBoy203/Strem_plus/archive/refs/heads/main.zip)** (a ZIP file).
2. **Unpack it:** right-click the ZIP and pick **Extract All**. It can't run from inside the ZIP.
3. **Start it:** open the new folder until you see **SETUP**, and double-click it. If Windows warns you, click
   **More info**, then **Run anyway** (or just **Run**).
4. **Answer the questions**, click **Install**, then **Open Strem+**.

![The setup window](docs/setup.jpg)

| It asks | Not sure? |
|---|---|
| Where is Stremio Enhanced? | Leave it as it is. If you don't have it, the setup gets it for you. |
| Do you use a VPN? | Pick yours. If it isn't listed, pick **Another VPN**. If you don't have one, pick **I don't use a VPN**. |
| Which plugins do you want? | Keep them all. You can switch them off later. |
| Do you want a Strem+ button? | Yes. It opens Stremio with everything working. |
| Where do downloaded videos go? | Leave it, or pick a drive with lots of space. |

### The first time you open it

1. Sign in to Stremio. The page reloads once by itself: that switches the plugins on.
2. Open a movie or episode and click the download button next to a stream.
3. Click **Downloads** in the bar on the left to see it.

From now on, open Stremio with the **Strem+** button on your desktop. To keep it on the taskbar, find
**Strem+** in the Start menu, right-click it and pick **Pin to taskbar**.

> Strem+ only adds features. It has no movies or shows in it: what you can watch depends on the add-ons you
> install in Stremio. Only download what you're allowed to.

---

## Everyday use

**Watching.** Click **Strem+**. When you close Stremio, your downloads finish first. If Strem+ turned your VPN
on, it then turns it off.

**Downloading.** There's a download button on episodes, on streams and in the player. **Season** on a stream
gets the whole season. A downloaded episode plays from the Downloads page, or from the episode itself.

**The Downloads page** has two tabs:
- **Personal Downloads:** everything you have, ready to play.
- **Download Streams:** what's downloading. The ▲ ▼ arrows change the order, **Select** picks several.

**Cleaning up.** Watched episodes are deleted by themselves. Click 📌 to keep one, or switch off **Delete
after watching**.

**Badges.** Point at a badge to see what it means. The funnel above the streams shows only the ones you
want, like 4K, or hides ones you don't.

![Badges on a list of streams](docs/badges.jpg)

**The Strem+ icon** by the clock shows how downloads are doing. Click it for the list, right-click it for a menu.
It turns blue while Stremio plays on a TV that uses your account.

**Changing things.** On the Downloads page, **⚡ Strem+ desktop shortcut** has the options for the button:
fullscreen, the sound fix, the Discord status, the VPN. Each plugin's own settings are under **Settings ›
Enhanced › Plugins**, behind its ⚙.

### If you use a VPN

- **Strem+ can turn these on and off for you:** NordVPN, Mullvad, Private Internet Access, Windscribe and newer
  versions of ExpressVPN. So far only NordVPN has been tested, so please [say so](https://github.com/BigBoy203/Strem_plus/issues)
  if yours gives trouble.
- **Any other VPN app:** turn it on yourself, then click **Strem+**. If you forget, it asks you.
- **Only download when the VPN is on** (on the Downloads page) makes torrent downloads wait for the VPN, and stops
  them if it drops.
- **VPN on your router, or not using one?** Your PC can't see a router's VPN, so switch that option off, or
  downloads will keep waiting.

### Update, change or remove

| To… | Do this |
|---|---|
| **Update** | On the Downloads page, click **Check for updates** under the title. Or download the ZIP again and run **SETUP**. Your downloads and settings stay. |
| **Change a choice** | Run **SETUP** again. |
| **Remove Strem+** | Open the `Strem+` folder and double-click **Uninstall Strem+**. Your videos and Stremio Enhanced stay. |
| **Do it all by hand** | Follow the [by-hand guide](manual/README.md). It also covers adding only the plugins. |

<details>
<summary><b>Coming from the older Strem+</b> (the one where you dragged a folder into %APPDATA%)?</summary>

Remove its helper first, because the two can't run together:

1. Press **Windows key + R**, paste `%APPDATA%\stremio-enhanced\strem-plus-helper` and press **Enter**.
2. Type `powershell` in the address bar of that folder and press **Enter**. Paste this and press **Enter**:
   `powershell -ExecutionPolicy Bypass -File install-startup.ps1 -Remove`
3. Delete the `strem-plus-helper` folder, then run **SETUP** and choose the downloads folder you already had.
4. On the Downloads page, click **Check files** to get your videos back on the list.
</details>

---

## Quick fixes

| Problem | Fix |
|---|---|
| "The Strem+ helper isn't running" | Close Stremio and open it with the **Strem+** button |
| Downloads keep waiting for the VPN | Turn your VPN on. If it is on, or you don't use one, switch off **Only download when the VPN is on** |
| A download stands still | Nobody may be sharing it: pick a stream with more seeders. With a VPN, try another server |
| A video has no sound | Open Stremio with **Strem+**, with **Fix silent Dolby audio** switched on |
| A downloaded video freezes for a few seconds | On the Downloads page, click **Convert ▾**, then **MP4** |
| Videos are in the folder but not on the page | On the Downloads page, click **Check files** |
| No Discord status | Use the Discord app, not the website. Quit it completely (right-click its icon by the clock) and open it again |
| A plugin is missing | Switch it on under **Settings › Enhanced › Plugins** |

Still stuck? [Open an issue](https://github.com/BigBoy203/Strem_plus/issues) and say what you clicked and what happened.
The log is `Strem+\helper\helper.log`. It lists what you downloaded, so check it before you share it.

---

## Good to know

**Where everything goes.** If the setup gets Stremio Enhanced for you, all of it is in one `Stremio` folder in your
user folder. You can pick other places.

```
Stremio\
  Stremio_Enhanced\   the app
  Strem+\             everything Strem+ adds
  Downloads\          your videos
```

If you already have Stremio Enhanced, `Strem+` goes next to it, never inside it, because an update of Stremio
Enhanced can empty its own folder.

**Privacy.** Strem+ runs on your PC and has no account or tracking of its own. It goes online for what you'd expect:
Stremio's own services, the torrents you play or download, Discord if you use the status, your VPN app's server list,
and GitHub once a day to look for an update. TheIntroDB shares anonymous usage, which you can turn off in its ⚙.

**What's in this repo**

| | |
|---|---|
| `SETUP.cmd` | Double-click to install, update or change Strem+ |
| `manual/` | Everything that gets installed, with a [by-hand guide](manual/README.md) |
| `installer/` | The setup window and the uninstaller |
| `docs/` | The pictures on this page |

How the parts work: [the helper](manual/Strem+/helper/README.md) (downloads and the button) and
[the icon and Discord status](manual/Strem+/tray/README.md).

## Thanks

- [Stremio Enhanced](https://github.com/REVENGE977/stremio-enhanced) by REVENGE977
- [TheIntroDB](https://github.com/TheIntroDB/stremio-enhanced-plugin), the skip-intro plugin (GPL-3.0)
- [stremio-presence](https://github.com/codeptor/stremio-presence) by codeptor (MIT), which the Discord status is
  built on
- [Stream Quality Picker](https://github.com/JZOnTheGit/stream-quality-picker), which inspired the look of the badges
- [FFmpeg](https://ffmpeg.org) (LGPL-3.0, see `manual/Strem+/ffmpeg`)
- The films in the pictures are open movies by the [Blender Foundation](https://studio.blender.org/films/)

Strem+ itself is under the [MIT license](LICENSE). It isn't made by or connected to Stremio.
