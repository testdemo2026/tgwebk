const CHINESE_LANG_CODE_RE = /^(?:zh(?:[-_]|$)|(?:classic|simplified)[-_]?zh|zh[-_]?cn|zhcn|cn$|cc$)/i;

export function isChineseLangCode(langCode?: string) {
  if(!langCode) return false;
  const normalized = langCode.trim().toLowerCase();
  return CHINESE_LANG_CODE_RE.test(normalized) ||
    normalized.includes('zh-hans') ||
    normalized.includes('zh-cn') ||
    normalized.includes('zh_cn') ||
    normalized.includes('zhcn');
}

export function isChineseDocumentLang() {
  return typeof(document) !== 'undefined' && isChineseLangCode(document.documentElement.lang);
}
