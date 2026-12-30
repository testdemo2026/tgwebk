// Prepares self-contained Windows x64 yt-dlp tool dependencies into desktop/tools/bin/:
//   - yt-dlp.exe
//   - ffmpeg.exe + ffprobe.exe
//   - deno.exe (required by yt-dlp 2025.11+ EJS YouTube extractor)
// Never uses host PATH at runtime; these files are bundled into resources/tools/yt-dlp/.

const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const binDir = path.resolve(__dirname, '../tools/bin');
const ytdlpPath = path.join(binDir, 'yt-dlp.exe');
const ffmpegPath = path.join(binDir, 'ffmpeg.exe');
const ffprobePath = path.join(binDir, 'ffprobe.exe');
const denoPath = path.join(binDir, 'deno.exe');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const YTDLP_ZIPAPP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
const ANDROID_YTDLP_PATH = path.resolve(__dirname, '../../android/app/src/main/res/raw/ytdlp');
const DENO_ZIP_URL = 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip';
const FFMPEG_ZIP_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';

async function downloadFile(url, dest) {
  console.log(`[prepare-tools] Downloading ${url} -> ${dest}`);
  const res = await fetch(url, {redirect: 'follow'});
  if(!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(dest), {recursive: true});
  const tmp = dest + '.tmp';
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, dest);
  console.log(`[prepare-tools] Saved ${path.basename(dest)} (${(buf.length / 1024 / 1024).toFixed(2)} MB)`);
}

function expandZip(zipPath, outDir) {
  const res = spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, '\'\'')}' -DestinationPath '${outDir.replace(/'/g, '\'\'')}' -Force`
  ], {stdio: 'inherit'});
  if(res.status !== 0) throw new Error(`Failed to extract ${zipPath}`);
}

function findFileRecursive(dir, filename) {
  const lower = filename.toLowerCase();
  for(const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if(entry.isDirectory()) {
      const found = findFileRecursive(full, filename);
      if(found) return found;
    } else if(entry.isFile() && entry.name.toLowerCase() === lower) {
      return full;
    }
  }
  return null;
}

function findLocalFfmpegDir() {
  const candidates = [
    process.env.TWEB_FFMPEG_BIN_DIR,
    'D:\\software\\office\\ffmpeg_Portable\\bin'
  ].filter(Boolean);
  for(const dir of candidates) {
    if(fs.existsSync(path.join(dir, 'ffmpeg.exe')) && fs.existsSync(path.join(dir, 'ffprobe.exe'))) {
      return dir;
    }
  }
  return null;
}

async function ensureYtDlp() {
  if(fs.existsSync(ytdlpPath) && fs.statSync(ytdlpPath).size > 1024 * 1024) {
    console.log('[prepare-tools] yt-dlp.exe already staged.');
  } else {
    await downloadFile(YTDLP_URL, ytdlpPath);
  }
  if(!fs.existsSync(ANDROID_YTDLP_PATH) || fs.statSync(ANDROID_YTDLP_PATH).size < 1024 * 1024) {
    await downloadFile(YTDLP_ZIPAPP_URL, ANDROID_YTDLP_PATH);
  }
}

async function ensureDeno() {
  if(fs.existsSync(denoPath) && fs.statSync(denoPath).size > 1024 * 1024) {
    console.log('[prepare-tools] deno.exe already staged.');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tweb-deno-'));
  try {
    const zip = path.join(tmpDir, 'deno.zip');
    await downloadFile(DENO_ZIP_URL, zip);
    const extracted = path.join(tmpDir, 'out');
    expandZip(zip, extracted);
    const found = findFileRecursive(extracted, 'deno.exe');
    if(!found) throw new Error('deno.exe not found inside archive');
    fs.copyFileSync(found, denoPath);
    console.log('[prepare-tools] Staged deno.exe');
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

async function ensureFfmpeg() {
  if(
    fs.existsSync(ffmpegPath) && fs.statSync(ffmpegPath).size > 1024 * 1024 &&
    fs.existsSync(ffprobePath) && fs.statSync(ffprobePath).size > 1024 * 1024
  ) {
    console.log('[prepare-tools] ffmpeg.exe and ffprobe.exe already staged.');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tweb-ffmpeg-'));
  try {
    const zip = path.join(tmpDir, 'ffmpeg.zip');
    await downloadFile(FFMPEG_ZIP_URL, zip);
    const extracted = path.join(tmpDir, 'out');
    expandZip(zip, extracted);
    const foundFfmpeg = findFileRecursive(extracted, 'ffmpeg.exe');
    const foundFfprobe = findFileRecursive(extracted, 'ffprobe.exe');
    if(!foundFfmpeg || !foundFfprobe) throw new Error('ffmpeg.exe / ffprobe.exe not found inside archive');
    fs.copyFileSync(foundFfmpeg, ffmpegPath);
    fs.copyFileSync(foundFfprobe, ffprobePath);
    console.log('[prepare-tools] Staged latest release ffmpeg.exe + ffprobe.exe');
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

async function main() {
  fs.mkdirSync(binDir, {recursive: true});
  await ensureYtDlp();
  await ensureFfmpeg();
  await ensureDeno();

  for(const [name, p, args] of [
    ['yt-dlp', ytdlpPath, ['--version']],
    ['ffmpeg', ffmpegPath, ['-version']],
    ['deno', denoPath, ['--version']]
  ]) {
    const check = spawnSync(p, args, {encoding: 'utf8', windowsHide: true, timeout: 10000});
    if(check.status !== 0) {
      throw new Error(`Bundled ${name} verification failed: ${check.stderr || check.error?.message}`);
    }
    const line = String(check.stdout || check.stderr || '').split(/\r?\n/)[0];
    console.log(`[prepare-tools] Verified ${name}: ${line}`);
  }
}

main().catch((err) => {
  console.error('[prepare-tools] Failed:', err.message);
  process.exit(1);
});
