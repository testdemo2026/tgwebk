/*
 * https://github.com/morethanwords/tweb
 * Copyright (C) 2019-2021 Eduard Kuzmenko
 * https://github.com/morethanwords/tweb/blob/master/LICENSE
 */

export const DOCUMENT_VIEWER_TEXT_LIMIT = 1024 * 1024;
export const DOCUMENT_VIEWER_PDF_LIMIT = 128 * 1024 * 1024;

export const TEXT_DOCUMENT_EXTENSIONS = /^(txt|text|log|md|markdown|rtf|srt|vtt|ass|ssa|lrc|nfo|json|ndjson|csv|tsv|xml|js|jsx|mjs|cjs|ts|tsx|vue|svelte|astro|css|scss|less|html|htm|py|java|kt|go|rs|c|cc|cpp|h|hpp|cs|php|rb|swift|lua|dart|r|scala|groovy|pl|pm|zig|nim|ex|exs|erl|hrl|clj|lisp|el|vim|cmake|sh|bat|cmd|ps1|ini|toml|conf|cfg|properties|env|sql|yaml|yml|gradle|diff|patch|gitignore|gitattributes|editorconfig|npmrc|yarnrc|babelrc|eslintrc|prettierrc)$/i;
const TEXT_DOCUMENT_BASENAMES = /^(readme|license|licence|changelog|authors|contributors|notice|makefile|dockerfile|procfile|caddyfile|gemfile|rakefile)$/i;

export function isPdfDocumentName(name: string, mimeType?: string) {
  if(name && /\.pdf$/i.test(name)) return true;
  return !!mimeType && /^application\/pdf\b/i.test(mimeType);
}

export function isTextDocumentName(name: string, mimeType?: string) {
  const base = (name || '').split(/[\\/]/).pop() || '';
  if(base.includes('.')) {
    const ext = base.split('.').pop() || '';
    if(TEXT_DOCUMENT_EXTENSIONS.test(ext)) return true;
  } else if(base && TEXT_DOCUMENT_BASENAMES.test(base)) {
    return true;
  }
  return !!mimeType && /^text\/|^application\/(json|ld\+json|xml|x-sh|javascript|typescript|x-yaml|toml)\b/i.test(mimeType);
}

export function isViewableDocumentName(name: string, mimeType?: string) {
  return isPdfDocumentName(name, mimeType) || isTextDocumentName(name, mimeType);
}
