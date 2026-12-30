import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {posix} from 'node:path';
import {parseSync} from 'vite';

const git = (...args) => execFileSync('git', args, {encoding: 'utf8', maxBuffer: 16 << 20});
const base = git('rev-parse', '--verify', (process.argv[2] || 'HEAD') + '^{commit}').trim();
const paths = git('diff', '--no-renames', '--name-only', '-z', '--diff-filter=AM', base, '--', 'src').split('\0');
paths.push(...git('ls-files', '--others', '--exclude-standard', '-z', '--', 'src').split('\0'));
const tracked = new Set(git('ls-tree', '-r', '--name-only', '-z', base, '--', 'src').split('\0'));

function findings(path, text) {
  const {module, comments, errors} = parseSync(path, text);
  if(errors.length) throw new Error(path + ': ' + errors[0].message);
  const result = [];
  function checkPath({value, start}, runtime) {
    const relative = /^\.\.?\//.test(value);
    const target = (relative ? posix.join(posix.dirname(path), value) :
      value.replace(/^@\//, 'src/').replace(/^@(lib|components)\//, 'src/$1/')).replace(/(?:\.d)?\.tsx?$/, '');
    if(/^src\/(layer|types)$/.test(target)) {
      result.push({start, message: 'Import through @' + target.slice(4) + '.'});
    } else if(relative && target.startsWith('src/')) {
      result.push({start, message: 'Import ' + target.replace(/^src\//, '@/') + ' through a tsconfig alias.'});
    }
    if(runtime && /^src\/(components|hooks|stores)\//.test(path) && !/^src\/components\/sidebar(Left|Right)\/index\.ts$/.test(path) &&
      /^src\/(?:lib\/(?:appImManager|appDialogsManager|internalLinkProcessor)|components\/(?:sidebarLeft|sidebarRight|solidJsTabs\/tabs))(?:\/index)?$/.test(target)) {
      result.push({start, message: 'Read ' + target + ' from hotReloadGuard at call time or use import type.'});
    }
  }
  for(const {moduleRequest, entries} of module.staticImports) {
    checkPath(moduleRequest, !entries.length || entries.some((entry) => !entry.isType));
  }
  for(const {entries} of module.staticExports) {
    for(const {moduleRequest, isType} of entries) {
      if(moduleRequest) checkPath(moduleRequest, !isType);
    }
  }
  for(const {moduleRequest: {start, end}} of module.dynamicImports) {
    const literal = text.slice(start, end);
    if(/^(['"\x60])[^'"\x60$]+\1$/.test(literal)) checkPath({start, value: literal.slice(1, -1)}, true);
  }
  for(const {value, start} of comments) {
    if(/^\s*(?:oxlint|eslint)-disable\b/.test(value) && !/\s--\s+\S/.test(value)) {
      result.push({start, message: 'Explain the exception with -- reason after ' + value.trim()});
    }
  }
  return result;
}

for(const path of paths) {
  if(!/\.tsx?$/.test(path) || /^src\/(?:vendor|opus-recorder|solid)\//.test(path)) continue;
  const text = readFileSync(path, 'utf8');
  const previous = tracked.has(path) ? findings(path, git('show', base + ':' + path)) : [];
  for(const {start, message} of findings(path, text)) {
    const index = previous.findIndex((entry) => entry.message === message);
    if(index !== -1) {
      previous.splice(index, 1);
      continue;
    }
    console.error(path + ':' + text.slice(0, start).split('\n').length + ' ' + message);
    process.exitCode = 1;
  }
}
