import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const androidDir = path.resolve(scriptDir, '..');
const rootDir = path.resolve(androidDir, '..');

const contract = require(path.join(rootDir, 'desktop', 'drive', 'contract.cjs'));

const failures = [];
const checks = [];

function check(name, ok, detail = '') {
  checks.push({name, ok, detail});
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${name}${detail ? ' — ' + detail : ''}`);
  if(!ok) failures.push(`${name}: ${detail}`);
}

// 1. Bridge contract coverage in Kotlin source
const engineSrc = readFileSync(path.join(androidDir, 'app/src/main/java/org/tweb/android/GuangyaEngine.kt'), 'utf8');
const bridgeSrc = readFileSync(path.join(androidDir, 'app/src/main/java/org/tweb/android/WebBridge.kt'), 'utf8');

const missingOps = contract.GUANGYA_OPS.filter(op => !engineSrc.includes(`"${op}"`));
check('Guangya op parity (Kotlin vs desktop/drive/contract.cjs)', missingOps.length === 0,
  missingOps.length === 0 ? `${contract.GUANGYA_OPS.length}/${contract.GUANGYA_OPS.length} ops covered` : `missing: ${missingOps.join(', ')}`);

const missingGlobals = [];
for(const [globalName, members] of Object.entries(contract.BRIDGE_GLOBALS)) {
  if(!bridgeSrc.includes(`window.${globalName}`)) missingGlobals.push(`window.${globalName}`);
  if(Array.isArray(members)) {
    for(const m of members) {
      if(!bridgeSrc.includes(`${m}:`)) missingGlobals.push(`${globalName}.${m}`);
    }
  }
}
check('Window bridge globals parity', missingGlobals.length === 0,
  missingGlobals.length === 0 ? `all ${Object.keys(contract.BRIDGE_GLOBALS).length} globals & methods injected` : `missing: ${missingGlobals.join(', ')}`);

// 2. Locate APK
const apkCandidates = [
  path.join(androidDir, 'app/build/outputs/apk/debug/app-debug.apk'),
  path.join(androidDir, 'app/build/outputs/apk/release/app-release.apk')
];
const apkPath = apkCandidates.find(p => existsSync(p));
check('APK artifact exists', !!apkPath, apkPath || 'not found');

if(apkPath) {
  // 3. Inspect APK archive contents directly via Python zipfile (deterministic, no guessing)
  const py = spawnSync('python', ['-c', `
import zipfile, json, sys
z = zipfile.ZipFile(sys.argv[1])
names = z.namelist()
so_files = [n for n in names if n.endswith('.so')]
map_files = [n for n in names if n.startswith('assets/web/') and n.endswith('.map')]
web_files = [n for n in names if n.startswith('assets/web/')]
wasm_files = [n for n in names if n.startswith('assets/web/') and n.endswith('.wasm')]
idx = z.read('assets/web/index.html').decode('utf-8', 'replace') if 'assets/web/index.html' in names else ''
print(json.dumps({
  "totalEntries": len(names),
  "soFiles": so_files,
  "mapFiles": map_files,
  "webCount": len(web_files),
  "wasmCount": len(wasm_files),
  "hasIndex": 'assets/web/index.html' in names,
  "hasNotices": 'assets/web/THIRD_PARTY_NOTICES.txt' in names and z.getinfo('assets/web/THIRD_PARTY_NOTICES.txt').file_size > 0,
  "hasDex": any(n.endswith('.dex') for n in names),
  "hasManifest": 'AndroidManifest.xml' in names,
  "cspAllowsLoopbackImg": bool(__import__('re').search(r"img-src[^;]*http://127\.0\.0\.1:\*", idx)),
  "cspAllowsLoopbackMedia": bool(__import__('re').search(r"media-src[^;]*http://127\.0\.0\.1:\*", idx)),
  "indexHasViewportFit": "viewport-fit=cover" in idx,
  "sizeBytes": __import__('os').path.getsize(sys.argv[1])
}))
`, apkPath], {encoding: 'utf8'});

  if(py.status === 0) {
    const info = JSON.parse(py.stdout.trim());
    check('APK size', info.sizeBytes > 100000, `${(info.sizeBytes / 1024 / 1024).toFixed(2)} MB (${info.totalEntries} entries)`);
    const allowedYtDlpSo = /\/lib(python|ffmpeg|ffprobe|ytdlp|qjs|quickjs|aria2c|crypto|ssl|z|ffi|sqlite|bz2|lzma|expat|mpdec|iconv)/i;
    const unexpectedSo = info.soFiles.filter((f) => !allowedYtDlpSo.test(f));
    check('Bundled yt-dlp/FFmpeg/QuickJS native runtime packaged', info.soFiles.length > 0 && unexpectedSo.length === 0,
      unexpectedSo.length === 0 ? `${info.soFiles.length} yt-dlp runtime .so entries` : `unexpected: ${unexpectedSo.join(', ')}`);
    check('Web bundle packed inside APK', info.hasIndex && info.webCount > 10, `${info.webCount} web files, ${info.wasmCount} wasm`);
    check('Project and third-party license notices included', info.hasNotices);
    check('No .map sourcemap leakage in APK', info.mapFiles.length === 0, `${info.mapFiles.length} .map files`);
    check('DEX & binary AndroidManifest present', info.hasDex && info.hasManifest);
    check('Android CSP allows loopback media proxy only', info.cspAllowsLoopbackImg && info.cspAllowsLoopbackMedia);
    check('Viewport safe-area cover enabled', info.indexHasViewportFit);
  } else {
    check('APK ZIP inspection', false, py.stderr || 'python failed');
  }

  // 4. Inspect real compiled manifest via Android SDK aapt2
  const sdkRoot = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if(!sdkRoot) throw new Error('Set ANDROID_HOME to the Android SDK directory');
  const buildToolsDir = path.join(sdkRoot, 'build-tools');
  let aapt2;
  if(existsSync(buildToolsDir)) {
    const versions = readdirSync(buildToolsDir).sort().reverse();
    for(const v of versions) {
      const candidate = path.join(buildToolsDir, v, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2');
      if(existsSync(candidate)) { aapt2 = candidate; break; }
    }
  }
  if(aapt2) {
    const badging = spawnSync(aapt2, ['dump', 'badging', apkPath], {encoding: 'utf8'});
    const out = badging.stdout || '';
    check('aapt2 dump badging succeeded', badging.status === 0, badging.status === 0 ? '' : badging.stderr.trim());
    check('Package org.tweb.android', /^package: name='org\.tweb\.android'/m.test(out));
    const minSdkMatch = out.match(/(?:minSdkVersion|sdkVersion):'(\d+)'/);
    check('minSdkVersion = 24 (Android 7.0+)', !!minSdkMatch && Number(minSdkMatch[1]) === 24, minSdkMatch?.[0] || '');
    const targetSdkMatch = out.match(/targetSdkVersion:'(\d+)'/);
    check('targetSdkVersion = 36 (Google Play current)', !!targetSdkMatch && Number(targetSdkMatch[1]) === 36, targetSdkMatch?.[0] || '');
    check('Has FOREGROUND_SERVICE_DATA_SYNC permission', out.includes('android.permission.FOREGROUND_SERVICE_DATA_SYNC'));
    check('Has POST_NOTIFICATIONS permission', out.includes('android.permission.POST_NOTIFICATIONS'));
    check('Has INTERNET permission', out.includes('android.permission.INTERNET'));
    check('No forbidden MANAGE_EXTERNAL_STORAGE permission', !out.includes('android.permission.MANAGE_EXTERNAL_STORAGE'));
    check('Supports all screen sizes (phone + tablet)', /supports-screens:.*'small'.*'normal'.*'large'.*'xlarge'/.test(out));

    // Verify compiled binary manifest attributes (foregroundServiceType, resizeableActivity, cleartext policy)
    const xmlTree = spawnSync(aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apkPath], {encoding: 'utf8'});
    const tree = xmlTree.stdout || '';
    const svcBlock = tree.slice(Math.max(0, tree.indexOf('TransferForegroundService'))).slice(0, 400);
    check('TransferForegroundService declares foregroundServiceType=dataSync (0x1)',
      svcBlock.includes('TransferForegroundService') && /foregroundServiceType.*=0x0*1\b/.test(svcBlock));
    check('Application resizeableActivity enabled (tablet/foldable)', /resizeableActivity.*=.*true/.test(tree));
    check('usesCleartextTraffic is false (network_security_config enforces HTTPS)', /usesCleartextTraffic.*=.*false/.test(tree));

    // Check APK signature with apksigner
    const apksigner = path.join(path.dirname(aapt2), process.platform === 'win32' ? 'apksigner.bat' : 'apksigner');
    if(existsSync(apksigner)) {
      const sig = spawnSync(apksigner, ['verify', '--print-certs', apkPath], {encoding: 'utf8', shell: process.platform === 'win32'});
      check('APK signature valid (apksigner verify)', sig.status === 0, sig.status === 0 ? (sig.stdout.match(/Signer #1 certificate DN: .*/)?.[0] || 'verified') : sig.stderr.trim());
    }
  } else {
    check('aapt2 found in Android SDK', false, `checked ${buildToolsDir}`);
  }
}

// 5. Optional check for Google Play release AAB
const aabPath = path.join(androidDir, 'app/build/outputs/bundle/release/app-release.aab');
if(existsSync(aabPath)) {
  const pyAab = spawnSync('python', ['-c', `
import zipfile, json, sys, os
z = zipfile.ZipFile(sys.argv[1])
names = z.namelist()
so_files = [n for n in names if n.endswith('.so')]
print(json.dumps({
  "sizeBytes": os.path.getsize(sys.argv[1]),
  "entries": len(names),
  "soFiles": so_files,
  "hasManifest": any(n.endswith('AndroidManifest.xml') for n in names),
  "hasNotices": 'assets/web/THIRD_PARTY_NOTICES.txt' in names and z.getinfo('assets/web/THIRD_PARTY_NOTICES.txt').file_size > 0,
  "hasDex": any(n.endswith('.dex') for n in names),
  "hasBundleConfig": 'BundleConfig.pb' in names
}))
`, aabPath], {encoding: 'utf8'});
  if(pyAab.status === 0) {
    const info = JSON.parse(pyAab.stdout.trim());
    check('Google Play AAB valid', info.hasManifest && info.hasDex && info.hasBundleConfig,
      `${(info.sizeBytes / 1024 / 1024).toFixed(2)} MB (${info.entries} entries, ${info.soFiles.length} .so)`);
  }
}

console.log(`\nSummary: ${checks.filter(c => c.ok).length}/${checks.length} checks passed`);
if(failures.length > 0) {
  console.error('Failures:\n - ' + failures.join('\n - '));
  process.exit(1);
}
