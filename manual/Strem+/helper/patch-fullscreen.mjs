// Makes F11 in Stremio Enhanced toggle the player's built-in (HTML) fullscreen instead of window
// fullscreen, so F11, the player's fullscreen button and Esc all control the same mode.
//
// Usage: node patch-fullscreen.mjs "<Stremio Enhanced install dir>" [--revert]
// Idempotent: does nothing if already patched. Keeps the original as resources\app.asar.orig.
// Must run while Stremio Enhanced is closed (the asar is in use while it runs).
import { readFileSync, writeFileSync, existsSync, copyFileSync, renameSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const [dir, flag] = process.argv.slice(2);
if (!dir) throw new Error("usage: node patch-fullscreen.mjs <install dir> [--revert]");
const asarPath = join(dir, "resources", "app.asar");
const backupPath = `${asarPath}.orig`;
const TARGET = "dist/main.js";
const MARKER = "stremio-fullscreen-patch";
const PATCHED =
  'window.webContents.executeJavaScript("document.fullscreenElement ? document.exitFullscreen() : ' +
  `document.documentElement.requestFullscreen()", true).catch(() => {}); // ${MARKER}`;
// The F11 handler, per Stremio Enhanced version. Only the line right after the F11 case is replaced
// (1.3.1 uses the same toggle call for the menu item and Cmd+Shift+F too).
const ORIGINALS = [
  /window\.setFullScreen\(!window\.isFullScreen\(\)\);/g,                                    // up to 1.3.0
  /(?<=case input\.key === 'F11' && input\.type === 'keyDown':\s*)\(0, WindowFullscreen_1\.setWindowFullscreen\)\(window, !\(0, WindowFullscreen_1\.isWindowFullscreen\)\(window\)\);/g, // 1.3.1+
];

if (flag === "--revert") {
  if (!existsSync(backupPath)) throw new Error(`no backup at ${backupPath}; nothing to revert`);
  copyFileSync(backupPath, asarPath);
  console.log("reverted to the original app.asar");
  process.exit(0);
}

const buf = readFileSync(asarPath);
const headerSize = buf.readUInt32LE(4);
const jsonLen = buf.readUInt32LE(12);
const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString("utf8"));
const dataStart = 8 + headerSize;

const entry = TARGET.split("/").reduce((node, part) => node?.files?.[part], header);
if (!entry || entry.offset === undefined) throw new Error(`${TARGET} not found in ${asarPath}`);
const oldOffset = Number(entry.offset);
const oldSize = entry.size;
const oldContent = buf.subarray(dataStart + oldOffset, dataStart + oldOffset + oldSize).toString("utf8");

if (oldContent.includes(MARKER)) {
  console.log("already patched");
  process.exit(0);
}
const ORIGINAL = ORIGINALS.find((re) => (oldContent.match(re) || []).length === 1);
if (!ORIGINAL) {
  throw new Error(`expected the F11 handler exactly once in ${TARGET}, found ${ORIGINALS.map((re) => (oldContent.match(re) || []).length).join("/")}; Stremio Enhanced changed, patch needs updating`);
}
const newContent = Buffer.from(oldContent.replace(ORIGINAL, () => PATCHED), "utf8");
const delta = newContent.length - oldSize;

// Every file stored after main.js moves by the size difference.
(function shift(node) {
  for (const child of Object.values(node.files || {})) {
    if (child.files) shift(child);
    else if (child.offset !== undefined && Number(child.offset) > oldOffset) child.offset = String(Number(child.offset) + delta);
  }
})(header);
entry.size = newContent.length;
if (entry.integrity) {
  const blockSize = entry.integrity.blockSize || 4 * 1024 * 1024;
  const blocks = [];
  for (let i = 0; i < newContent.length; i += blockSize) {
    blocks.push(createHash("sha256").update(newContent.subarray(i, i + blockSize)).digest("hex"));
  }
  entry.integrity = { ...entry.integrity, hash: createHash("sha256").update(newContent).digest("hex"), blocks };
}

const json = Buffer.from(JSON.stringify(header), "utf8");
const padded = Math.ceil(json.length / 4) * 4;
const head = Buffer.alloc(16 + padded);
head.writeUInt32LE(4, 0);
head.writeUInt32LE(8 + padded, 4);
head.writeUInt32LE(4 + padded, 8);
head.writeUInt32LE(json.length, 12);
json.copy(head, 16);

const data = buf.subarray(dataStart);
const out = Buffer.concat([
  head,
  data.subarray(0, oldOffset),
  newContent,
  data.subarray(oldOffset + oldSize),
]);

if (!existsSync(backupPath)) copyFileSync(asarPath, backupPath);
const tmpPath = `${asarPath}.patching`;
writeFileSync(tmpPath, out);
try {
  renameSync(tmpPath, asarPath); // fails rather than half-writing if Stremio Enhanced has the file open
} catch (err) {
  rmSync(tmpPath, { force: true });
  throw new Error(`could not replace ${asarPath} (is Stremio Enhanced running?): ${err.message}`);
}
console.log("patched: F11 now toggles the built-in fullscreen");
