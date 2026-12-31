const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

function git(...args) {
  return execFileSync('git', args, {encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']});
}

// Also catches forced additions, renamed files and files removed by a later commit.
function privatePath(name) {
  if(['.env.example', '.env.local.example'].includes(name)) return false;
  return /^(desktop|android)\/release\/|^android\/local\.properties$|(^|\/)(Login|Data|Cache|Downloads|Logs|Transfers|dev-data|local-data|TWeb Desktop Data|tgwebk-[^/]+-Portable(?:\.zip(?:\.sha256)?)?)(\/|$)/i.test(name) ||
    /(^|\/)(\.env(?:\..*)?|\.npmrc|\.upgrade-[^/]*|cookies\.txt|Local State|id_rsa|id_ed25519)$|\.(apk(?:\.sha256)?|aab|jks|keystore|key|pem|p12|pfx|session(-journal)?|sqlite\d*(-\w+)?|log|dmp)$/i.test(name);
}

function check(args) {
  const files = git(...args, '--no-renames', '--diff-filter=AMT', '--name-only', '-z', '--').split('\0').filter(Boolean);
  if(files.some(privatePath)) throw Error('Private path');
  if(!files.length) return;
  const patch = git(...args, '--no-renames', '--no-ext-diff', '--no-textconv', '--diff-filter=AMT', '--unified=0', '--');
  if(/^\+.*(?:-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|gh[pousr]_[a-zA-Z0-9]{36,}|github_pat_[a-zA-Z0-9_]{60,}|https?:\/\/[^/\s:@]+:[^/\s@]+@|(?:api_hash|auth_key|session_string|RELEASE_(?:STORE|KEY)_PASSWORD)["']?\s*[:=]\s*["'][^"'\s]{12,}["'])/im.test(patch)) {
    throw Error('Possible secret');
  }
}

function checkCommits(from, to) {
  if(!/^[a-f0-9]{40}$/.test(to)) throw Error('Invalid revision');
  const exclusions = /^0+$/.test(from) ? ['--not', '--remotes=origin'] : ['^' + from];
  const commits = git('rev-list', to, ...exclusions).trim().split('\n').filter(Boolean);
  for(const commit of commits) check(['diff-tree', '--root', '-m', '-r', '--no-commit-id', '-p', commit]);
}

function guard() {
  check(['diff', '--cached']);
  if(git('ls-files', '-z').split('\0').some(privatePath)) throw Error('Tracked private file');
  for(const name of ['desktop/release/test/Login/file', 'android/release/test.apk', '.env.local']) {
    git('check-ignore', '-q', '--', name);
  }
}

function install() {
  const dir = git('rev-parse', '--git-path', 'hooks').trim();
  if(path.resolve(dir) !== path.resolve('.git/hooks')) throw Error('Custom hooks directory');
  for(const hook of ['pre-commit', 'pre-push']) {
    const target = path.join(dir, hook);
    const script = '#!/bin/sh\nexec node desktop/scripts/private-files.cjs ' + hook + '\n';
    if(!fs.existsSync(target)) fs.writeFileSync(target, script, {flag: 'wx', mode: 0o755});
    else if(fs.readFileSync(target, 'utf8') !== script) throw Error('Existing Git hook');
  }
}

if(require.main === module) {
  process.chdir(path.resolve(__dirname, '../..'));
  try {
    guard();
    if(process.argv[2] === 'install') install();
    if(process.argv[2] === 'pre-push') {
      for(const line of fs.readFileSync(0, 'utf8').trim().split('\n').filter(Boolean)) {
        const [, to, , from] = line.split(' ');
        if(!/^0+$/.test(to)) checkCommits(from, to);
      }
    }
  } catch{
    console.error('Git privacy check failed. Inspect staged paths, outgoing commits, ignore rules and local hooks. No file contents logged.');
    process.exitCode = 1;
  }
}
module.exports = {guard, checkCommits, privatePath};
