/**
 * @name StreamInfoBadges
 * @description Quality, HDR, codec, seeder and aspect-ratio badges on every stream, a badge filter, plus fixes for silent or stuttering audio.
 * @updateUrl https://raw.githubusercontent.com/BigBoy203/Strem_plus/main/manual/plugins/ai-upscale-badge.plugin.js
 * @source https://github.com/BigBoy203/Strem_plus
 * @version 2.5.4
 * @author BigBoy203
 */

(() => {
  "use strict";

  // Kept separate from StreamQualityPicker on purpose: that plugin updates itself from GitHub,
  // which would overwrite any edits made inside it.

  // Clear upscale tags in release names.
  const SURE = [
    /\bAI[\s._-]*(?:up[\s._-]*scal\w*|enhanc\w*|remaster\w*|restor\w*|4K|2160p|1080p|UHD)\b/i,
    /\b(?:up[\s._-]*scal(?:e|ed|ing)|upconvert(?:ed)?|up[\s._-]*rez(?:zed)?)\b/i,
    /\b(?:Topaz|Video[\s._-]*AI|Real[\s._-]*ESRGAN|ESRGAN|Waifu2x|Anime4K|AIUS|AIUP)\b/i,
  ];
  // A lone "AI" token in a release name usually means an upscale, but it's not certain.
  const MAYBE = /(?:^|[\s._\-\[\(])AI(?=$|[\s._\-\]\)])/;

  // Audio Stremio's built-in (Chromium) player can't play: it has to be converted by Stremio's
  // streaming server, so it starts slower, and plays silent if the converter isn't working.
  const AUDIO = [
    { kind: "DTS",   re: /\bDTS(?:[\s._-]?(?:HD|X|MA|ES))?\b/i },
    { kind: "DOLBY", re: /\b(?:DDP|DD\+|E-?AC-?3|DD[\s._-]?\d\.\d|AC-?3|TrueHD|Atmos|Dolby[\s._-]?Digital)/i },
  ];
  function audioKind(text) {
    for (const a of AUDIO) { const m = text.match(a.re); if (m) return { kind: a.kind, tag: m[0] }; }
    return null;
  }

  // Badge colours: [background, text, border].
  const TONE = {
    "4K": ["rgba(96,165,250,.12)", "#60a5fa", "rgba(96,165,250,.22)"],
    "1080p": ["rgba(74,222,128,.12)", "#4ade80", "rgba(74,222,128,.22)"],
    "720p": ["rgba(250,204,21,.12)", "#facc15", "rgba(250,204,21,.22)"],
    "SD": ["rgba(161,161,170,.10)", "#a1a1aa", "rgba(161,161,170,.18)"],
    DV: ["rgba(192,132,252,.14)", "#c084fc", "rgba(192,132,252,.28)"],
    "HDR10+": ["rgba(251,191,36,.14)", "#fbbf24", "rgba(251,191,36,.28)"],
    HDR10: ["rgba(110,231,183,.14)", "#6ee7b7", "rgba(110,231,183,.28)"],
    HDR: ["rgba(110,231,183,.14)", "#6ee7b7", "rgba(110,231,183,.28)"],
    ATMOS: ["rgba(125,211,252,.14)", "#7dd3fc", "rgba(125,211,252,.28)"],
    REMUX: ["rgba(240,171,252,.14)", "#f0abfc", "rgba(240,171,252,.28)"],
    "WEB-DL": ["rgba(209,213,219,.10)", "#d1d5db", "rgba(209,213,219,.18)"],
    BluRay: ["rgba(165,180,252,.14)", "#a5b4fc", "rgba(165,180,252,.28)"],
    codec: ["rgba(255,255,255,.06)", "#c4c4cc", "rgba(255,255,255,.12)"],
    AUDIO: ["rgba(56,189,248,.14)", "#7dd3fc", "rgba(56,189,248,.35)"],
    AI: ["rgba(249,115,22,.16)", "#fb923c", "rgba(249,115,22,.35)"],
    AR: ["rgba(244,114,182,.12)", "#f472b6", "rgba(244,114,182,.28)"],
    "AR-FULL": ["rgba(74,222,128,.12)", "#4ade80", "rgba(74,222,128,.22)"],
  };
  // Shown in the tooltip when you hover a badge.
  const BADGE_TIPS = {
    "4K": "4K (2160p): the sharpest picture, the biggest files",
    "1080p": "Full HD (1080p): great picture at a sensible size",
    "720p": "HD (720p): smaller files, a softer picture",
    SD: "Standard definition: low resolution, small files",
    DV: "Dolby Vision: premium HDR that adjusts brightness scene by scene. Looks best on a Dolby Vision screen",
    "HDR10+": "HDR10+: HDR that adjusts brightness scene by scene",
    HDR10: "HDR10: brighter highlights and richer colour on HDR screens",
    HDR: "HDR: brighter highlights and richer colour on HDR screens",
    HEVC: "HEVC (x265): same quality in about half the size. Plays directly in Stremio",
    "H.264": "H.264 (x264): the most compatible video format, but bigger files",
    AV1: "AV1: the newest and smallest format, but Stremio has to convert it, so it may freeze briefly",
    "10-BIT": "10-bit colour: smoother gradients, less banding in skies and shadows",
    REMUX: "REMUX: an untouched copy of the disc. Best possible quality, huge files",
    "WEB-DL": "WEB-DL: taken straight from a streaming service, not re-encoded",
    BluRay: "BluRay: encoded from a Blu-ray disc. Usually great quality",
    ATMOS: "Dolby Atmos: 3D surround sound. Stremio plays it as stereo",
  };
  // Which badges to show: one toggle each in this plugin's ⚙ (Settings › Enhanced › Plugins).
  // All on until turned off; values come back as true/false or "true"/"false".
  const show = {};
  const on = (k) => show[k] !== false && show[k] !== "false";

  // Everything worth a badge in one stream's addon name + description.
  function badgesFor(text, seeds) {
    const b = [];
    const res = /\b(?:4k|2160p|uhd)\b/i.test(text) ? "4K" : /\b1080p\b/i.test(text) ? "1080p" : /\b720p\b/i.test(text) ? "720p"
      : /\b(?:480p|576p|sd|dvdrip)\b/i.test(text) ? "SD" : null;
    if (res && on("showRes")) b.push([res, res]);
    if (on("showDV") && /\bDV\b|\bDoVi\b|Dolby[\s._-]?Vision/i.test(text)) b.push(["DV", "DV"]);
    if (on("showHDR")) {
      if (/\bHDR10\+|HDR10plus/i.test(text)) b.push(["HDR10+", "HDR10+"]);
      else if (/\bHDR10\b/i.test(text)) b.push(["HDR10", "HDR10"]);
      else if (/\bHDR\b/i.test(text)) b.push(["HDR", "HDR"]);
    }
    const codec = /\b(?:x265|h\.?265|hevc)\b/i.test(text) ? "HEVC" : /\bav1\b/i.test(text) ? "AV1" : /\b(?:x264|h\.?264|avc)\b/i.test(text) ? "H.264" : null;
    if (codec && on("showCodec")) b.push(["codec", codec]);
    if (on("show10bit") && /\b10[\s._-]?bit\b/i.test(text)) b.push(["codec", "10-BIT"]);
    if (on("showSource")) {
      if (/\bREMUX\b/i.test(text)) b.push(["REMUX", "REMUX"]);
      else if (/\bWEB[\s._-]?DL\b/i.test(text)) b.push(["WEB-DL", "WEB-DL"]);
      else if (/\bBlu[\s._-]?Ray\b|\bBDRip\b|\bBRRip\b/i.test(text)) b.push(["BluRay", "BluRay"]);
    }
    if (on("showAtmos") && /\bAtmos\b/i.test(text)) b.push(["ATMOS", "ATMOS"]);
    // Aspect-ratio hints in the name (most releases don't say; the ⤢ Ratio button measures it).
    if (on("showArHints")) {
      if (/\bIMAX\b/i.test(text)) b.push(["AR", "IMAX", "IMAX version: some or all scenes fill more of the screen (1.90:1 or taller) instead of having black bars"]);
      if (/\bopen[\s._-]?matte\b/i.test(text)) b.push(["AR", "OPEN MATTE", "Open matte: the full camera frame, with extra picture at the top and bottom instead of black bars"]);
      else if (/\bfull[\s._-]?(?:frame|screen)\b/i.test(text)) b.push(["AR", "FULL FRAME", "Full frame: fills a 16:9 screen, no black bars (sometimes cropped at the sides)"]);
    }
    return { badges: b, seeds: on("showSeeds") ? seeds : -1 };
  }
  const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  function badgeHTML(tone, label, tip) {
    const [bg, fg, bd] = TONE[tone] || TONE.codec;
    return `<span class="sib-b" style="background:${bg};color:${fg};border-color:${bd}" data-sib-tip="${escHtml(tip || BADGE_TIPS[label] || label)}">${escHtml(label)}</span>`;
  }
  // Seeder strength: four bars, like a signal meter.
  function seedHTML(seeds) {
    if (seeds < 0) return "";
    const lvl = seeds >= 500 ? 4 : seeds >= 200 ? 3 : seeds >= 50 ? 2 : seeds >= 1 ? 1 : 0;
    const c = lvl ? ["#ef4444", "#f97316", "#eab308", "#4ade80"][lvl - 1] : "#52525b";
    let bars = "";
    for (let i = 0; i < 4; i++) bars += `<i style="height:${5 + i * 3}px"${i < lvl ? ' class="on"' : ""}></i>`;
    const say = ["No seeders: it probably won't start", "Few seeders: may be slow to start or buffer", "Some seeders: should play, may buffer at times", "Plenty of seeders: should start quickly", "Lots of seeders: fast and smooth"][lvl];
    return `<span class="sib-seed" style="color:${c}" data-sib-tip="${seeds.toLocaleString()} seeders (people sharing it). ${say}"><span class="sib-bars">${bars}</span><b>${seeds.toLocaleString()}</b></span>`;
  }

  function classify(text) {
    for (const re of SURE) { const m = text.match(re); if (m) return { level: "sure", tag: m[0].trim() }; }
    const m = text.match(MAYBE);
    return m ? { level: "maybe", tag: "AI" } : null;
  }

  // The text of one stream in Stremio's own list (addon name + description), which is where
  // addons like Torrentio put the release name.
  // Stremio Web 5.1 (Nov 2026) stream rows: <a> > info (heading > name, description) + play button.
  const STREAMS = 'section[class*="streams-"]';
  const HEAD = '[class*="info-"] > [class*="heading-"]';
  const NAME = '[class*="heading-"] > [class*="name-"]';
  const DESC = '[class*="info-"] > [class*="description-"]';
  function streamText(a) {
    const name = a.querySelector(NAME)?.textContent || "";
    const desc = a.querySelector(DESC)?.textContent || "";
    return (name + "\n" + desc).trim() || a.textContent || "";
  }

  // Torrentio-style descriptions start with the torrent name (later lines are the file inside a
  // pack and the 👤/💾/⚙️ details). Skip a first line that is already one of those detail lines.
  function releaseName(a) {
    const desc = a.querySelector(DESC);
    const text = desc?.getAttribute("title") || desc?.textContent || "";
    return text.split("\n").map((l) => l.trim()).find((l) => l && !/^(👤|💾|⚙|🔗|🌐|📺|🎞|🔊)/u.test(l)) || "";
  }

  const STYLE = `
.aiu-tname{font-size:11.5px;line-height:1.4;color:rgba(255,255,255,.62);margin:-4px 0 9px;word-break:break-word}
.aiu-chip{padding:2px 8px;border-radius:5px;font-size:9.5px;font-weight:700;letter-spacing:.3px;
  background:rgba(249,115,22,.16);color:#fb923c;border:1px solid rgba(249,115,22,.35)}
.aiu-chip.maybe{background:rgba(249,115,22,.07);color:rgba(251,146,60,.75);border-style:dashed}
.sqp-c.aiu-card{border-color:rgba(249,115,22,.22)!important}
.aiu-best{display:inline-block;margin-left:6px;padding:0 5px;border-radius:4px;font-size:9.5px;background:rgba(0,0,0,.35);color:#fdba74}
/* Badges under the release text, and the seeder meter on the name line ("Torrentio 1080p ▂▄▆ 375"). */
.sib-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:4px}
.sib-seedcol{flex:none;display:inline-flex}
.sib-b{padding:2px 8px;border-radius:5px;font-size:11px;font-weight:700;letter-spacing:.3px;border:1px solid;white-space:nowrap;pointer-events:auto}
.sib-b.maybe{border-style:dashed;opacity:.8}
.sib-seed{display:inline-flex;align-items:flex-end;gap:5px;cursor:default}
.sib-bars{display:flex;align-items:flex-end;gap:2px}
.sib-seed i{display:block;width:4px;border-radius:1.5px;background:rgba(255,255,255,.1)}
.sib-seed i.on{background:currentColor}
.sib-seed b{font-size:12px;font-weight:700;line-height:1}
.sib-b{cursor:default}
#sib-tip{position:fixed;z-index:2147483647;max-width:280px;padding:8px 11px;border-radius:8px;pointer-events:none;
  background:var(--modal-background-color,#111);color:var(--foreground-color-primary,var(--primary-foreground-color,#fff));border:1px solid rgba(255,255,255,.14);
  font-size:12.5px;line-height:1.4;font-weight:500;box-shadow:0 8px 24px rgba(0,0,0,.5);opacity:0;transition:opacity .1s}
#sib-tip.on{opacity:1}
.aiu-audio{padding:2px 8px;border-radius:5px;font-size:9.5px;font-weight:700;letter-spacing:.3px;
  background:rgba(56,189,248,.14);color:#7dd3fc;border:1px solid rgba(56,189,248,.35)}
.sib-ar{cursor:pointer;background:rgba(255,255,255,.04);color:rgba(255,255,255,.7);border:1px dashed rgba(255,255,255,.28)}
.sib-ar:hover{background:rgba(255,255,255,.12);color:#fff}
.sib-ar.busy{cursor:pointer;border-style:solid;animation:sib-pulse 1.2s ease-in-out infinite}
.sib-ar.fail{color:rgba(255,255,255,.45)}
@keyframes sib-pulse{50%{opacity:.5}}
/* Badge filter: funnel at the right end of the list's title row, and its menu. */
.sib-hide{display:none!important}
.sib-fbtn{flex:none;margin-left:auto;position:relative;display:flex;align-items:center;justify-content:center;width:40px;height:40px;
  border-radius:10px;cursor:pointer;color:var(--foreground-color-primary,var(--primary-foreground-color,#fff));opacity:.65;transition:opacity .12s,background .12s}
.sib-fbtn:hover,.sib-fbtn:focus-visible,.sib-fbtn.open{opacity:1;background:rgba(255,255,255,.08);outline:none}
.sib-fbtn.on{opacity:1;color:var(--primary-accent-color,#7b5bf5)}
.sib-fcount{position:absolute;top:3px;right:2px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;box-sizing:border-box;
  background:var(--primary-accent-color,#7b5bf5);color:#fff;font-size:10px;font-weight:800;line-height:16px;text-align:center}
#sib-fpop{position:fixed;z-index:2147483646;width:300px;display:none;flex-direction:column;border-radius:12px;overflow:hidden;
  background:var(--modal-background-color,#16161c);color:var(--foreground-color-primary,var(--primary-foreground-color,#fff));
  border:1px solid rgba(255,255,255,.12);box-shadow:0 14px 40px rgba(0,0,0,.55);font-size:13px}
#sib-fpop.on{display:flex}
.sib-fhead{display:flex;align-items:center;justify-content:space-between;padding:12px 14px 10px;border-bottom:1px solid rgba(255,255,255,.08)}
.sib-fhead b{font-size:14px}
.sib-fclear{cursor:pointer;color:var(--primary-accent-color,#a78bfa);font-weight:600;font-size:12.5px}
.sib-fclear:hover{text-decoration:underline}
.sib-flist{overflow-y:auto;padding:4px 0 6px;min-height:0;flex:1}
.sib-fglabel{padding:8px 14px 3px;font-size:10.5px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;opacity:.45}
.sib-frow{display:flex;align-items:center;gap:8px;padding:4px 14px}
.sib-frow.hide .sib-fchip{opacity:.4;text-decoration:line-through}
.sib-frow.zero .sib-fchip,.sib-frow.zero .sib-fn{opacity:.3}
.sib-fchip{flex:1;min-width:0;display:flex;align-items:center;padding:2px 0}
.sib-fn{min-width:28px;text-align:right;font-weight:700;font-variant-numeric:tabular-nums;opacity:.75}
.sib-fseg{display:flex;border:1px solid rgba(255,255,255,.14);border-radius:7px;overflow:hidden}
.sib-fseg button{all:unset;cursor:pointer;padding:3px 9px;font-size:11.5px;font-weight:600;opacity:.6}
.sib-fseg button+button{border-left:1px solid rgba(255,255,255,.14)}
.sib-fseg button:hover{opacity:1;background:rgba(255,255,255,.07)}
.sib-fseg button.on[data-m="only"]{opacity:1;background:rgba(74,222,128,.18);color:#4ade80}
.sib-fseg button.on[data-m="hide"]{opacity:1;background:rgba(248,113,113,.18);color:#f87171}
.sib-fnone{padding:16px 14px;opacity:.6}
.sib-ffoot{padding:9px 14px;border-top:1px solid rgba(255,255,255,.08);font-size:12px;opacity:.6}
.sib-fempty{padding:14px 16px;margin:8px 0;border-radius:10px;background:rgba(255,255,255,.05);font-size:13.5px;opacity:.85}
#aiu-toast{position:fixed;top:24px;left:50%;transform:translateX(-50%);z-index:1001;background:#000;color:rgba(255,255,255,.92);
  padding:12px 18px;border-radius:12px;font-family:PlusJakartaSans,Arial,sans-serif;font-size:14px;box-shadow:0 12px 30px rgba(0,0,0,.45)}
`;
  const style = document.createElement("style");
  style.id = "aiu-style";
  style.textContent = STYLE;
  document.head.appendChild(style);

  function chip(hit) {
    const s = document.createElement("span");
    s.className = "aiu-chip" + (hit.level === "maybe" ? " maybe" : "");
    s.textContent = hit.level === "maybe" ? "AI?" : "AI UPSCALE";
    s.title = hit.level === "maybe"
      ? `Release name has a lone "AI" tag, which usually means an AI upscale.`
      : `AI-upscaled release (tagged "${hit.tag}"). Picture detail was generated, not from the original master.`;
    return s;
  }

  function audioChip(hit) {
    const s = document.createElement("span");
    s.className = "aiu-audio";
    s.textContent = hit.kind + " AUDIO";
    s.title = `${hit.kind === "DTS" ? "DTS" : "Dolby"} audio (tagged "${hit.tag}"). Stremio's player can't play it directly, so Stremio's streaming server converts it: it can take a few seconds longer to start, and plays silent if the converter isn't working.`;
    return s;
  }

  // ---------------------------------------------------------------- aspect ratio (⤢ Ratio button)
  // Stream lists don't say whether a picture has black bars: most releases are a 16:9 frame with the
  // bars inside the picture. So on request, play the stream in a hidden, muted player (through
  // Stremio's streaming server, like pressing play and skipping ahead), grab a few frames from the
  // middle and measure the black rows/columns. Only the pieces around those frames are fetched.
  // One check at a time; results are remembered per stream.
  const AR_KEY = "sib.aspect";
  const arDone = (() => { try { return JSON.parse(localStorage.getItem(AR_KEY) || "{}"); } catch (_) { return {}; } })();
  const arState = new Map();  // stream key -> "queued" | "busy" | "fail:<reason>"
  const arQueue = [];
  const hrefInfo = new Map(); // link href -> { key, src } (or null: can't be checked)
  const RATIOS = [[1.33, "4:3"], [1.5, "3:2"], [1.66, "1.66:1"], [1.78, "16:9"], [1.85, "1.85:1"], [1.9, "1.90:1"],
    [2, "2:1"], [2.2, "2.20:1"], [2.39, "2.39:1"], [2.55, "2.55:1"], [2.76, "2.76:1"]];
  const ratioName = (r) => { const k = RATIOS.reduce((a, b) => (Math.abs(b[0] - r) < Math.abs(a[0] - r) ? b : a)); return Math.abs(k[0] - r) / k[0] < 0.035 ? k[1] : r.toFixed(2) + ":1"; };

  function serverUrl() {
    try { const u = JSON.parse(localStorage.getItem("profile")).settings.streamingServerUrl; if (u) return u.replace(/\/+$/, ""); } catch (_) {}
    return "http://127.0.0.1:11470";
  }
  // The stream behind a row: Stremio puts it, deflated and base64'd, in the row's #/player/... link.
  async function streamOf(href) {
    const enc = (href || "").split("/")[2];
    if (!/^#\/player\//.test(href || "") || !enc) return null;
    const bin = Uint8Array.from(atob(decodeURIComponent(enc)), (c) => c.charCodeAt(0));
    return JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("deflate"))).text());
  }
  async function infoFor(href) {
    if (hrefInfo.has(href)) return hrefInfo.get(href);
    hrefInfo.set(href, undefined); // decoding
    let info = null;
    try {
      const s = await streamOf(href);
      if (s?.infoHash && Number.isInteger(s.fileIdx)) {
        const ih = s.infoHash.toLowerCase();
        info = { key: `${ih}:${s.fileIdx}`, src: `${serverUrl()}/${ih}/${s.fileIdx}`, infoHash: ih, sources: Array.isArray(s.sources) ? s.sources : [] };
      }
      else if (s?.url && /^https?:/i.test(s.url)) info = { key: s.url, src: s.url };
    } catch (_) {}
    hrefInfo.set(href, info);
    return info;
  }

  // Bars in one frame: how many rows/columns at each edge are (almost) black.
  function measureFrame(g, W, H) {
    const d = g.getImageData(0, 0, W, H).data;
    const lum = (x, y) => { const i = (y * W + x) * 4; return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; };
    // A row/column is bar when almost all of it is truly black (bars are pure black; even a night
    // scene's picture has some faint detail): a small logo or subtitle line printed in the bar doesn't
    // make it picture.
    const rowDark = (y) => { let n = 0; for (let x = 0; x < W; x++) if (lum(x, y) >= 10 && ++n > W * 0.03) return false; return true; };
    const colDark = (x) => { let n = 0; for (let y = 0; y < H; y++) if (lum(x, y) >= 10 && ++n > H * 0.03) return false; return true; };
    let t = 0; while (t < H && rowDark(t)) t++;
    let b = 0; while (b < H - t && rowDark(H - 1 - b)) b++;
    let l = 0; while (l < W && colDark(l)) l++;
    let r = 0; while (r < W - l && colDark(W - 1 - r)) r++;
    // Real bars are the same on both sides; a dark edge of the picture on one side only isn't a bar.
    const v = Math.min(t, b), h = Math.min(l, r);
    return { t: v, b: v, l: h, r: h };
  }
  // Torrents: set the torrent up on the streaming server the way Stremio's player does, with the
  // stream's own trackers. Asking for the file without this makes the server start the torrent with
  // no trackers (it then hunts for peers through DHT alone, which can take minutes), and it never
  // adds trackers to a torrent it already has. So an empty leftover from an earlier try is removed first.
  const engineStats = async (srv, ih) => { try { const r = await fetch(`${srv}/${ih}/stats.json`, { cache: "no-store" }); return r.ok ? await r.json() : null; } catch (_) { return null; } };
  const removeIfEmpty = async (srv, ih) => { const st = await engineStats(srv, ih); if (st && !st.name && !(st.files || []).length) await fetch(`${srv}/${ih}/remove`).catch(() => {}); };
  const CANCELLED = "cancelled";
  async function prepareTorrent(info, signal) {
    const srv = serverUrl(), ih = info.infoHash;
    await removeIfEmpty(srv, ih);
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 60000);
    const stop = () => ctl.abort(); signal.addEventListener("abort", stop, { once: true });
    try {
      const r = await fetch(`${srv}/${ih}/create`, { method: "POST", headers: { "content-type": "application/json" }, signal: ctl.signal,
        body: JSON.stringify({ torrent: { infoHash: ih }, peerSearch: { sources: info.sources.length ? info.sources : [`dht:${ih}`], min: 40, max: 200 } }) });
      const st = await r.json().catch(() => ({}));
      if (!(st.files || []).length) throw new Error("Couldn't reach anyone sharing this torrent");
    } catch (e) {
      await removeIfEmpty(srv, ih);
      if (signal.aborted) throw new Error(CANCELLED);
      throw e.name === "AbortError" ? new Error("Couldn't reach anyone sharing this torrent within a minute") : e;
    } finally { clearTimeout(tm); signal.removeEventListener("abort", stop); }
  }
  async function measure(info, signal) {
    if (info.infoHash) await prepareTorrent(info, signal);
    if (signal.aborted) throw new Error(CANCELLED);
    const src = info.src;
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.playsInline = true;
    v.style.cssText = "position:fixed;left:-10px;top:-10px;width:2px;height:2px;opacity:0;pointer-events:none";
    document.body.appendChild(v);
    const wait = (ev, ms) => new Promise((res, rej) => {
      const done = (f) => { clearTimeout(tm); v.removeEventListener(ev, ok); v.removeEventListener("error", bad); signal.removeEventListener("abort", cancel); f(); };
      const ok = () => done(res), bad = () => done(() => rej(new Error("Stremio can't play this file directly")));
      const cancel = () => done(() => rej(new Error(CANCELLED)));
      const tm = setTimeout(() => done(() => rej(new Error("The stream didn't load in time (few seeders?)"))), ms);
      v.addEventListener(ev, ok, { once: true }); v.addEventListener("error", bad, { once: true });
      if (signal.aborted) cancel(); else signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      v.src = src;
      await wait("loadedmetadata", 90000);
      if (!v.videoWidth || !isFinite(v.duration)) throw new Error("No picture found in this file");
      const W = 320, H = Math.max(2, Math.round((W * v.videoHeight) / v.videoWidth));
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const g = c.getContext("2d", { willReadFrequently: true });
      const frames = [];
      for (const p of [0.25, 0.4, 0.55, 0.7]) {
        v.currentTime = v.duration * p;
        await wait("seeked", 45000);
        await new Promise((r) => setTimeout(r, 200)); // (a hidden paused player never reports frames as shown)
        g.drawImage(v, 0, 0, W, H);
        const f = measureFrame(g, W, H);
        // Skip near-black frames (night scenes, fades): they look like one big bar.
        if (H - f.t - f.b > H * 0.35 && W - f.l - f.r > W * 0.35) frames.push(f);
      }
      if (frames.length < 2) throw new Error("Too many dark scenes to measure");
      const dar = v.videoWidth / v.videoHeight; // display shape of the whole frame
      // Group frames whose shapes agree (within 4%). The shape most frames share is the answer; a
      // second shape seen in 2+ frames means it changes between scenes (IMAX-style). A lone odd frame
      // (a dark edge, credits, a title card) is ignored.
      const ratios = frames.map((f) => (dar * (W - f.l - f.r) / W) / ((H - f.t - f.b) / H));
      const groups = [];
      for (const r of ratios) { const g = groups.find((x) => Math.abs(x.r - r) / x.r < 0.04); if (g) { g.n++; g.sum += r; g.r = g.sum / g.n; } else groups.push({ r, n: 1, sum: r }); }
      groups.sort((a, b) => b.n - a.n);
      const main = groups[0], other = groups.find((g) => g !== main && g.n >= 2);
      const lo = other ? Math.min(main.r, other.r) : main.r, hi = other ? Math.max(main.r, other.r) : main.r;
      return { r: +main.r.toFixed(3), lo: +lo.toFixed(3), hi: +hi.toFixed(3), mixed: !!other, at: Date.now() };
    } finally { v.removeAttribute("src"); v.load(); v.remove(); }
  }
  // How many checks run at once: "Ratio checks at once" in this plugin's ⚙ (Settings › Enhanced › Plugins).
  let maxChecks = 1;
  const running = new Map(); // stream key -> AbortController of a check in progress
  function runQueue() {
    while (running.size < maxChecks && arQueue.length) runJob(arQueue.shift());
  }
  async function runJob(job) {
    const ctl = new AbortController();
    running.set(job.key, ctl);
    arState.set(job.key, "busy"); scan();
    try { arDone[job.key] = await measure(job, ctl.signal); arState.delete(job.key); try { localStorage.setItem(AR_KEY, JSON.stringify(arDone)); } catch (_) {} }
    catch (e) {
      let why = String(e.message || e);
      if (ctl.signal.aborted || why === CANCELLED) {
        arState.delete(job.key); // back to "⤢ Ratio"
        if (job.infoHash) removeIfEmpty(serverUrl(), job.infoHash);
        return;
      }
      // Say how many sharers were actually reached: listed seeder counts are often stale.
      if (job.infoHash && /in time/.test(why)) {
        const st = await engineStats(serverUrl(), job.infoHash);
        if (st) why = `Only ${st.peers || 0} ${st.peers === 1 ? "person" : "people"} sharing it could be reached so far (seeder counts in the list are often out of date). Trying again in a minute or two is often quicker`;
      }
      arState.set(job.key, "fail:" + why);
    } finally { running.delete(job.key); scan(); runQueue(); }
  }
  async function checkRatio(href) {
    const info = await infoFor(href);
    if (!info) return;
    const st = arState.get(info.key);
    if (st === "busy" || st === "queued") return;
    arState.set(info.key, "queued");
    arQueue.push(info);
    scan(); runQueue();
  }
  // Clicking a queued or running check cancels it.
  function cancelCheck(key) {
    const i = arQueue.findIndex((j) => j.key === key);
    if (i >= 0) { arQueue.splice(i, 1); arState.delete(key); scan(); return; }
    running.get(key)?.abort(); // runJob tidies up and starts the next one
  }

  // Settings, in Stremio Enhanced's own plugin settings (the ⚙ next to StreamInfoBadges): one toggle
  // per badge, then the Ratio checks setting. Plain text only: Enhanced shows HTML in these as code
  // (it used to draw it).
  // Stremio Enhanced keeps a plugin's settings list until the app quits and refuses a second one,
  // so clear it first (a page reload re-runs this).
  const SE = typeof StremioEnhancedAPI !== "undefined" ? StremioEnhancedAPI : null;
  const setMax = (v) => { const n = Math.min(5, Math.max(1, parseInt(v, 10) || 1)); if (n !== maxChecks) { maxChecks = n; runQueue(); } };
  const BADGE_SETTINGS = [
    ["showRes", "Resolution", "4K, 1080p, 720p or SD."],
    ["showDV", "Dolby Vision", "HDR that adjusts scene by scene. Best on a Dolby Vision screen."],
    ["showHDR", "HDR", "HDR, HDR10 or HDR10+. Brighter highlights and richer colour on HDR screens."],
    ["showCodec", "Video format", "HEVC, H.264 or AV1. AV1 has to be converted, so it may freeze briefly."],
    ["show10bit", "10-bit colour", "Smoother skies and shadows."],
    ["showSource", "Source", "REMUX (untouched disc copy, huge), WEB-DL (from a streaming service) or BluRay."],
    ["showAtmos", "Dolby Atmos", "Surround sound. Stremio plays it as stereo."],
    ["showAudio", "DTS and Dolby sound", "Sound Stremio has to convert, so it may start a few seconds later."],
    ["showAI", "AI upscale", "Warns when AI enlarged a lower-quality source. AI? means it probably did."],
    ["showSeeds", "Seeders", "How many people share the torrent. More means faster starts."],
    ["showArHints", "IMAX and full screen", "When the name says IMAX, Open Matte or Full Frame."],
    ["showRatio", "Ratio button", "Checks a stream for black bars. Takes 5 to 30 seconds."],
  ];
  const BADGE_KEYS = ["showRes", "showDV", "showHDR", "showCodec", "show10bit", "showSource", "showAtmos", "showAudio", "showAI", "showSeeds", "showArHints", "showRatio"];
  function applySettings(s) {
    if (!s) return;
    for (const k of BADGE_KEYS) if (k in s) show[k] = s[k];
    if ("ratioChecks" in s) setMax(s.ratioChecks);
    scheduleScan();
  }
  if (SE?.registerSettings) (async () => {
    try { await window.StremioEnhancedAPI?.clearRegisteredSettings?.("ai-upscale-badge"); } catch (_) {}
    try {
      await SE.registerSettings([
        ...BADGE_SETTINGS.map(([key, label, description]) => ({ key, type: "toggle", label, description, defaultValue: true })),
        { key: "ratioChecks", type: "select", label: "Ratio checks at once",
          description: "More at once is quicker, but they share your connection.",
          defaultValue: "1", options: [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n === 1 ? "1 at a time" : `${n} at once` })) },
      ]);
    } catch (e) { console.warn("[StreamInfoBadges] settings:", e); }
    try {
      const saved = {};
      for (const k of [...BADGE_KEYS, "ratioChecks"]) { const v = await SE.getSetting(k); if (v !== undefined && v !== null) saved[k] = v; }
      applySettings(saved);
      SE.onSettingsSaved?.(applySettings);
    } catch (_) {}
  })();
  // The ratio badge or button for one stream row (html), or "" while its link is being decoded.
  function arHTML(a) {
    const href = a.getAttribute("href") || "";
    if (!hrefInfo.has(href)) { infoFor(href).then(() => scheduleScan()); return ""; }
    const info = hrefInfo.get(href);
    if (!info) return "";
    const res = arDone[info.key], st = arState.get(info.key);
    const attr = `data-sib-ar="${escHtml(href)}"`;
    if (res) {
      const name = res.mixed ? `${ratioName(res.lo)}–${ratioName(res.hi)}` : ratioName(res.r);
      const full = !res.mixed && Math.abs(res.r - 16 / 9) / (16 / 9) < 0.035;
      const barPct = res.r > 16 / 9 ? Math.round((1 - (16 / 9) / res.r) * 100) : 0;
      const tip = res.mixed ? `The picture shape changes between scenes (${ratioName(res.lo)} to ${ratioName(res.hi)}), like IMAX releases: black bars in some scenes, full screen in others.`
        : full ? "16:9: fills a 16:9 screen, no black bars."
        : res.r > 16 / 9 ? `${name}: wider than a 16:9 screen, so black bars at the top and bottom (about ${barPct}% of the screen).`
        : `${name}: narrower than a 16:9 screen, so black bars at the sides.`;
      return badgeHTML(full ? "AR-FULL" : "AR", full ? "16:9 FULL" : name, tip + " Measured from the stream itself. Click to measure again.").replace('class="sib-b"', `class="sib-b sib-ar-res" ${attr}`);
    }
    if (st === "busy") return `<span class="sib-b sib-ar busy" ${attr} data-sib-tip="Checking: loading a few frames of this stream (5-30 s). Click to cancel.">⤢ Checking…</span>`;
    if (st === "queued") return `<span class="sib-b sib-ar busy" ${attr} data-sib-tip="Waiting for a free slot (Ratio checks at once, in this plugin's settings). Click to cancel.">⤢ Queued</span>`;
    if (st?.startsWith("fail:")) return `<span class="sib-b sib-ar fail" ${attr} data-sib-tip="${escHtml(st.slice(5))}. Click to try again.">⤢ Can't tell</span>`;
    return `<span class="sib-b sib-ar" ${attr} data-sib-tip="Check the aspect ratio (black bars or full screen): briefly loads a few frames of this stream, 5-30 s. Nothing is downloaded to your Downloads.">⤢ Ratio</span>`;
  }
  // The rows are links that start playback, so the button's clicks never reach them.
  for (const ev of ["pointerdown", "mousedown", "mouseup", "click", "dblclick"]) {
    document.addEventListener(ev, (e) => {
      const el = e.target.closest?.("[data-sib-ar]");
      if (!el) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      if (ev !== "click") return;
      const href = el.dataset.sibAr;
      const st = arState.get(hrefInfo.get(href)?.key);
      if (st === "busy" || st === "queued") { cancelCheck(hrefInfo.get(href).key); return; }
      if (el.classList.contains("sib-ar-res")) { const info = hrefInfo.get(href); if (info) { delete arDone[info.key]; arState.delete(info.key); } }
      checkRatio(href);
    }, true);
  }

  function scan() {
    const box = document.querySelector(STREAMS);
    if (!box) { closePop(); return; }
    // DownloadAhead hides the TV add-on's "⬇ Download" rows (.da-remote); they aren't counted.
    const links = [...box.querySelectorAll("a:not(.da-remote)")];
    const texts = links.map(streamText);
    const hits = texts.map((t) => (on("showAI") ? classify(t) : null));
    const audio = texts.map((t) => (on("showAudio") ? audioKind(t) : null));

    // Stremio's own list. Everything is added next to Stremio's name and description, never inside
    // them, so the text stays untouched (StreamQualityPicker reads it to build its cards).
    links.forEach((a, i) => {
      const desc = a.querySelector(DESC), head = a.querySelector(HEAD);
      if (!desc || !head) return;
      const seedM = (desc.textContent || "").match(/👤\s*(\d[\d,]*)/u);
      const info = badgesFor(texts[i], seedM ? parseInt(seedM[1].replace(/,/g, ""), 10) : -1);
      let html = info.badges.map(([tone, label, tip]) => badgeHTML(tone, label, tip)).join("");
      if (audio[i]) html += badgeHTML("AUDIO", audio[i].kind + " AUDIO", `${audio[i].kind === "DTS" ? "DTS" : "Dolby"} sound (${audio[i].tag}): Stremio converts it as it plays, so it may take a few seconds longer to start`);
      if (hits[i]) html += badgeHTML("AI", hits[i].level === "maybe" ? "AI?" : "AI UPSCALE", hits[i].level === "maybe"
        ? `Possibly an AI upscale: the name has a lone "AI" tag`
        : `AI upscale (${hits[i].tag}): a lower-resolution source enlarged by AI. The extra detail is invented, not from the original`).replace('class="sib-b"', `class="sib-b${hits[i].level === "maybe" ? " maybe" : ""}"`);
      // What the filter (funnel in the list header) matches on: the badges this row shows.
      const labels = info.badges.map((b) => b[1]);
      if (audio[i]) labels.push(audio[i].kind + " AUDIO");
      if (hits[i]) labels.push(hits[i].level === "maybe" ? "AI?" : "AI UPSCALE");
      if (info.seeds === 0) labels.push("NO SEEDERS");
      const lsig = labels.join("|");
      if (a.dataset.sibLabels !== lsig) a.dataset.sibLabels = lsig;
      if (on("showRatio")) html += arHTML(a);
      // Seeder meter on the name line, right after "Torrentio 1080p".
      let seed = head.querySelector(":scope > .sib-seedcol");
      const seedH = seedHTML(info.seeds);
      if (seedH) {
        if (!seed) { seed = document.createElement("div"); seed.className = "sib-seedcol"; const n = head.querySelector(NAME); n ? n.after(seed) : head.appendChild(seed); }
        if (seed.dataset.sig !== seedH) { seed.innerHTML = seedH; seed.dataset.sig = seedH; }
      } else seed?.remove();
      // Badges right under the release text.
      let row = desc.parentElement.querySelector(":scope > .sib-row");
      if (!html) { row?.remove(); return; }
      if (!row) { row = document.createElement("div"); row.className = "sib-row"; desc.after(row); }
      if (row.dataset.sig !== html) { row.innerHTML = html; row.dataset.sig = html; }
    });

    applyFilter(box, links);

    // StreamQualityPicker's cards: data-sqp is the index of the original link.
    const root = document.getElementById("sqp-root");
    if (!root) return;
    root.querySelectorAll(".sqp-c[data-sqp]").forEach((card) => {
      if (card.dataset.aiuDone) return;
      card.dataset.aiuDone = "1";
      const link = links[Number(card.dataset.sqp)];

      // Full torrent name under the card's title row.
      const torrent = link ? releaseName(link) : "";
      if (torrent) {
        const n = document.createElement("div");
        n.className = "aiu-tname";
        n.textContent = torrent;
        card.querySelector(".sqp-r1")?.after(n);
      }

      const row = card.querySelector(".sqp-r2");
      const au = audio[Number(card.dataset.sqp)];
      if (au && row) row.appendChild(audioChip(au));

      const hit = hits[Number(card.dataset.sqp)];
      if (!hit) return;
      card.classList.add("aiu-card");
      if (row) row.appendChild(chip(hit));
    });

    // Say so on a Best button that points at an upscale.
    root.querySelectorAll(".sqp-bp[data-sqp]").forEach((btn) => {
      const hit = hits[Number(btn.dataset.sqp)];
      const mark = btn.querySelector(".aiu-best");
      if (hit && !mark) {
        const m = document.createElement("span");
        m.className = "aiu-best";
        m.textContent = hit.level === "maybe" ? "AI?" : "AI";
        btn.title = "This pick is an AI-upscaled release";
        btn.appendChild(m);
      } else if (!hit && mark) mark.remove();
    });
  }

  // ---------------------------------------------------------------- filter (funnel in the stream list header)
  // A funnel button at the right end of the stream list's title row ("S1 E1 · Pilot"). It opens a
  // menu of every badge in the current list with how many streams have it, and Only / Hide for each.
  // "Only" picks in the same group are either-or (Only 4K + Only 1080p = 4K or 1080p); across groups
  // all must match (… and HEVC). Any "Hide" match hides the stream. Kept between episodes and restarts.
  const FILTER_KEY = "sib.filter";
  const FILTER_GROUPS = [
    ["Resolution", ["4K", "1080p", "720p", "SD"]],
    ["Colour", ["DV", "HDR10+", "HDR10", "HDR", "10-BIT"]],
    ["Video format", ["HEVC", "H.264", "AV1"]],
    ["Source", ["REMUX", "WEB-DL", "BluRay"]],
    ["Sound", ["ATMOS", "DOLBY AUDIO", "DTS AUDIO"]],
    ["AI upscale", ["AI UPSCALE", "AI?"]],
    ["Picture shape", ["IMAX", "OPEN MATTE", "FULL FRAME"]],
    ["Seeders", ["NO SEEDERS"]],
  ];
  const GROUP_OF = {};
  FILTER_GROUPS.forEach(([g, ls]) => ls.forEach((l) => (GROUP_OF[l] = g)));
  const TONE_OF = { HEVC: "codec", "H.264": "codec", AV1: "codec", "10-BIT": "codec", "DOLBY AUDIO": "AUDIO", "DTS AUDIO": "AUDIO",
    "AI UPSCALE": "AI", "AI?": "AI", IMAX: "AR", "OPEN MATTE": "AR", "FULL FRAME": "AR", "NO SEEDERS": "SD" };
  const FILTER_TIPS = { "DOLBY AUDIO": "Dolby sound (DDP, AC3, TrueHD)", "DTS AUDIO": "DTS sound", "AI UPSCALE": "AI-upscaled releases",
    "AI?": "Possibly AI-upscaled (a lone \"AI\" tag)", IMAX: "IMAX versions", "OPEN MATTE": "Open matte versions", "FULL FRAME": "Full frame versions",
    "NO SEEDERS": "Torrents nobody is sharing right now: they probably won't start" };
  // label -> "only" | "hide"
  let filt = (() => { try { const f = JSON.parse(localStorage.getItem(FILTER_KEY) || "{}"); return f && typeof f === "object" ? f : {}; } catch (_) { return {}; } })();
  const saveFilt = () => { try { localStorage.setItem(FILTER_KEY, JSON.stringify(filt)); } catch (_) {} };
  const labelsOf = (a) => (a.dataset.sibLabels ? a.dataset.sibLabels.split("|") : []);
  // skipGroup / skipLabel leave out that group's Only picks and that label's own pick: used for the
  // menu's counts, so they show what each choice would give with the other filters as they are.
  function passes(labels, skipGroup, skipLabel) {
    const set = new Set(labels), only = {};
    for (const [l, m] of Object.entries(filt)) {
      if (l === skipLabel) continue;
      if (m === "hide" && set.has(l)) return false;
      if (m === "only" && (GROUP_OF[l] || l) !== skipGroup) (only[GROUP_OF[l] || l] ||= []).push(l);
    }
    return Object.values(only).every((ls) => ls.some((l) => set.has(l)));
  }

  const FUNNEL = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3.5 5h17l-6.6 7.7v5.6l-3.8 1.9v-7.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  let fCounts = {}, fAll = {}, fTotal = 0, fShown = 0, fBtn = null;
  const pop = document.createElement("div");
  pop.id = "sib-fpop";
  document.body.appendChild(pop);

  function applyFilter(box, links) {
    // counts: how many streams each badge would show, given the other filters (BluRay picked →
    // the Resolution numbers drop to the BluRay streams). all: in the whole list, so a badge
    // stays in the menu at 0 instead of disappearing.
    const counts = {}, all = {};
    let shown = 0;
    for (const a of links) {
      const ls = labelsOf(a);
      for (const l of ls) {
        all[l] = (all[l] || 0) + 1;
        if (passes(ls, GROUP_OF[l] || l, l)) counts[l] = (counts[l] || 0) + 1;
      }
      const ok = passes(ls);
      if (ok) shown++;
      if (a.classList.contains("sib-hide") === ok) a.classList.toggle("sib-hide", !ok);
    }
    // An addon's heading ("Torrentio") goes too when all of its streams are hidden.
    box.querySelectorAll('section[class*="group-"]').forEach((g) => {
      const hide = !!g.querySelector("a") && !g.querySelector("a:not(.sib-hide)");
      if (g.classList.contains("sib-hide") !== hide) g.classList.toggle("sib-hide", hide);
    });
    fCounts = counts; fAll = all; fTotal = links.length; fShown = shown;

    const body = box.querySelector(':scope > [class*="body-"]');
    let empty = body?.querySelector(":scope > .sib-fempty");
    if (body && links.length && !shown) {
      if (!empty) { empty = document.createElement("div"); empty.className = "sib-fempty"; body.prepend(empty); }
      const t = `The filter hides all ${links.length} streams.`;
      if (empty.dataset.sig !== t) { empty.innerHTML = `${t} <span class="sib-fclear" data-sib-fclear>Clear filter</span>`; empty.dataset.sig = t; }
    } else empty?.remove();

    const row = box.querySelector('[class*="header-"] [class*="title-row-"]');
    if (row) {
      let btn = row.querySelector(":scope > .sib-fbtn");
      if (!btn) {
        btn = document.createElement("div");
        btn.className = "sib-fbtn";
        btn.tabIndex = 0;
        btn.setAttribute("role", "button");
        btn.setAttribute("aria-label", "Filter streams by badge");
        row.appendChild(btn);
      }
      const active = Object.keys(filt).length;
      const html = FUNNEL + (active ? `<span class="sib-fcount">${active}</span>` : "");
      if (btn.dataset.sig !== html) { btn.innerHTML = html; btn.dataset.sig = html; }
      btn.classList.toggle("on", !!active);
      const tipText = active ? `Filter on: showing ${shown} of ${links.length} streams. Click to change` : "Filter streams by badge";
      if (btn.dataset.sibTip !== tipText) btn.dataset.sibTip = tipText;
      fBtn = btn;
    }
    if (pop.classList.contains("on")) renderPop();
  }

  function renderPop() {
    let any = false;
    const groups = FILTER_GROUPS.map(([g, ls]) => {
      const items = ls.filter((l) => fAll[l] || filt[l]).map((l) => {
        any = true;
        const m = filt[l] || "", n = fCounts[l] || 0;
        const zero = !n && m !== "hide";
        const chipH = badgeHTML(TONE_OF[l] || l, l, FILTER_TIPS[l] || BADGE_TIPS[l]);
        const say = (what) => `${what} streams with ${l}`;
        const nTip = Object.keys(filt).length ? `${n} with the other filters (${fAll[l] || 0} in the whole list)` : `${n} of ${fTotal} streams`;
        return `<div class="sib-frow${m ? " " + m : ""}${zero ? " zero" : ""}"><span class="sib-fchip">${chipH}</span>`
          + `<span class="sib-fn" title="${escHtml(nTip)}">${n}</span>`
          + `<span class="sib-fseg"><button data-sib-f="${escHtml(l)}" data-m="only" class="${m === "only" ? "on" : ""}" title="${escHtml(say("Show only"))}">Only</button>`
          + `<button data-sib-f="${escHtml(l)}" data-m="hide" class="${m === "hide" ? "on" : ""}" title="${escHtml(say("Hide"))}">Hide</button></span></div>`;
      }).join("");
      return items ? `<div class="sib-fgroup"><div class="sib-fglabel">${g}</div>${items}</div>` : "";
    }).join("");
    const active = Object.keys(filt).length;
    const html = `<div class="sib-fhead"><b>Filter streams</b>${active ? `<span class="sib-fclear" data-sib-fclear>Clear all</span>` : ""}</div>`
      + (any ? `<div class="sib-flist">${groups}</div>` : `<div class="sib-fnone">No badges in this list yet.</div>`)
      + `<div class="sib-ffoot">Showing ${fShown} of ${fTotal} streams</div>`;
    if (pop.dataset.sig !== html) {
      const list = pop.querySelector(".sib-flist"), keep = list ? list.scrollTop : 0;
      pop.innerHTML = html; pop.dataset.sig = html;
      const nl = pop.querySelector(".sib-flist"); if (nl) nl.scrollTop = keep;
    }
    placePop();
  }
  function placePop() {
    if (!fBtn?.isConnected) return closePop();
    const r = fBtn.getBoundingClientRect(), w = pop.offsetWidth;
    const top = Math.round(r.bottom + 8);
    pop.style.top = top + "px";
    pop.style.left = Math.round(Math.max(8, Math.min(r.right - w, innerWidth - w - 8))) + "px";
    pop.style.maxHeight = Math.max(160, innerHeight - top - 16) + "px";
  }
  function openPop() { pop.classList.add("on"); fBtn?.classList.add("open"); renderPop(); }
  function closePop() { pop.classList.remove("on"); fBtn?.classList.remove("open"); }
  function setFilter(l, m) {
    if (filt[l] === m) delete filt[l]; else filt[l] = m;
    saveFilt(); scheduleScan();
  }
  document.addEventListener("click", (e) => {
    const t = e.target;
    if (t.closest?.(".sib-fbtn")) { e.preventDefault(); e.stopPropagation(); pop.classList.contains("on") ? closePop() : openPop(); return; }
    const f = t.closest?.("[data-sib-f]");
    if (f) { e.preventDefault(); e.stopPropagation(); setFilter(f.dataset.sibF, f.dataset.m); return; }
    if (t.closest?.("[data-sib-fclear]")) { e.preventDefault(); e.stopPropagation(); filt = {}; saveFilt(); scheduleScan(); return; }
    if (pop.classList.contains("on") && !t.closest?.("#sib-fpop")) closePop();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pop.classList.contains("on")) { e.stopPropagation(); closePop(); return; }
    if ((e.key === "Enter" || e.key === " ") && e.target.closest?.(".sib-fbtn")) { e.preventDefault(); pop.classList.contains("on") ? closePop() : openPop(); }
  }, true);
  addEventListener("resize", () => { if (pop.classList.contains("on")) placePop(); });
  addEventListener("hashchange", closePop);

  // ---------------------------------------------------------------- silent-start guard
  // If Stremio's server can't inspect a file in time (e.g. the torrent has no peers yet), the
  // player plays it directly, and Dolby/DTS audio is then silent. If a video plays for 6 s with no
  // audio decoded at all, restart it once: by then the server can inspect it and converts the audio.
  // Web player only. Stremio Enhanced 1.3's mpv player decodes Dolby/DTS itself and plays files
  // directly (no converter gaps), and its stand-in <video> (class "stremio-shell-bridge-video")
  // always reports 0 audio bytes decoded and a buffer covering the whole file: treating it as a
  // real <video> restarted every mpv stream after 6 s with "No sound detected" (2026-12-11).
  const isMpvStandIn = (v) => !!v && (v.classList.contains("stremio-shell-bridge-video") || "__enhancedMainPatched" in v);
  const GUARD_KEY = "aiu.audioRetry";
  function retried() { try { return JSON.parse(sessionStorage.getItem(GUARD_KEY) || "{}"); } catch (_) { return {}; } }
  let watch = null; // { route, startAt, audioAt0 }
  setInterval(() => {
    const v = document.querySelector("video");
    const route = location.hash;
    if (!route.startsWith("#/player/") || !v || isMpvStandIn(v)) { watch = null; return; }
    if (!watch || watch.route !== route) watch = { route, playedFrom: null };
    if (v.paused || v.readyState < 3) return;
    if (watch.playedFrom == null) { watch.playedFrom = v.currentTime; return; }
    if (v.currentTime - watch.playedFrom < 6 || watch.done) return;
    watch.done = true;
    const decoded = v.webkitAudioDecodedByteCount;
    if (typeof decoded !== "number" || decoded > 0) return;      // audio is playing (or can't tell)
    const seen = retried();
    const key = route.split("/").slice(-1)[0];
    if (seen[key] && Date.now() - seen[key] < 10 * 60_000) return; // only once per episode
    seen[key] = Date.now();
    try { sessionStorage.setItem(GUARD_KEY, JSON.stringify(seen)); } catch (_) {}
    const t = document.createElement("div");
    t.id = "aiu-toast"; t.textContent = "No sound detected. Restarting the stream so Stremio converts the audio…";
    document.body.appendChild(t);
    setTimeout(() => location.reload(), 1500);
  }, 1000);

  // ---------------------------------------------------------------- gap skipper
  // When the server converts audio, video and audio pieces come from separate ffmpeg runs and
  // leave tiny holes (a fraction of a second) between pieces. Stremio's player is set to tolerate
  // no holes at all, so it freezes at each one even with plenty buffered. If playback is stuck right
  // before a hole under a second long, jump over it.
  let lastT = -1, stuckSince = 0;
  setInterval(() => {
    const v = document.querySelector("video");
    if (!v || isMpvStandIn(v) || !location.hash.startsWith("#/player/") || v.paused || v.seeking || v.ended) { stuckSince = 0; return; }
    const t = v.currentTime;
    if (Math.abs(t - lastT) > 0.01) { lastT = t; stuckSince = 0; return; }
    if (!stuckSince) { stuckSince = Date.now(); return; }
    if (Date.now() - stuckSince < 400) return;
    const b = v.buffered;
    for (let i = 0; i < b.length; i++) {
      const gap = b.start(i) - t;
      if (gap > 0 && gap < 1) {
        v.currentTime = b.start(i) + 0.05;
        console.info(`[StreamInfoBadges] skipped a ${gap.toFixed(2)} s gap at ${t.toFixed(2)} s`);
        stuckSince = 0;
        return;
      }
    }
  }, 200);

  // ---------------------------------------------------------------- tooltips
  // Instant, theme-coloured tooltips for the badges (the browser's own title tooltips are slow and
  // easy to miss). One floating box, kept inside the window.
  const tip = document.createElement("div");
  tip.id = "sib-tip";
  document.body.appendChild(tip);
  let tipFor = null;
  document.addEventListener("mouseover", (e) => {
    const el = e.target.closest?.("[data-sib-tip]");
    if (el === tipFor) return;
    tipFor = el;
    if (!el) { tip.classList.remove("on"); return; }
    tip.textContent = el.dataset.sibTip;
    const r = el.getBoundingClientRect();
    tip.style.left = "0px"; tip.style.top = "0px"; tip.classList.add("on");
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = r.left + r.width / 2 - w / 2, y = r.top - h - 8;
    if (y < 8) y = r.bottom + 8;                                 // no room above: show below
    x = Math.max(8, Math.min(x, innerWidth - w - 8));
    tip.style.left = Math.round(x) + "px"; tip.style.top = Math.round(y) + "px";
  });
  addEventListener("scroll", () => { tipFor = null; tip.classList.remove("on"); }, true);

  let queued = false;
  function scheduleScan() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; scan(); });
  }
  new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
  scan();
})();
