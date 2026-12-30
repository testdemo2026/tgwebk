import I18n, {type LangPackKey} from '@lib/langPack';
import lang, {downloadsZh} from '@/lang';
import langSign from '@/langSign';
import zhHansBase from '@/langZh/base';
import zhHansSupplement, {SERVER_UNTRANSLATED_ENGLISH_KEYS} from '@/langZh/supplement';
import zhHansCountries from '@/langZh/countries';
import Countries from '@/countries';
import {isChineseLangCode} from '@/langZh/detect';
import {getInvalidLangKeys} from '@/scripts/lib/validateLangStrings';
import commonStateStorage from '@lib/commonStateStorage';
import rootScope from '@lib/rootScope';
import type {LangPackDifference} from '@layer';

describe('Simplified Chinese (zh-hans) localization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('covers 100% of lang.ts and langSign.ts keys with valid formatter strings', () => {
    expect(getInvalidLangKeys(zhHansBase)).toEqual([]);
    expect(getInvalidLangKeys(zhHansSupplement)).toEqual([]);

    const allKeys = Object.keys({...lang, ...langSign});
    const missing = allKeys.filter((key) => !(key in downloadsZh) && !(key in zhHansBase) && !(key in zhHansSupplement));
    expect(missing).toEqual([]);
  });

  test('covers all countries for offline zh-hans country picker', () => {
    const missingCountries = Countries.countries.filter((country) => !zhHansCountries[country.iso2]);
    expect(missingCountries).toEqual([]);
  });

  test('recognizes official and community Simplified Chinese language codes', () => {
    for(const code of ['zh', 'zh-hans', 'zh-hans-beta', 'zh-hans-raw', 'zh-CN', 'zh_cn', 'classic-zh-cn', 'zhcncc', 'cn', 'cc']) {
      expect(isChineseLangCode(code), code).toBe(true);
    }
    for(const code of ['en', 'ru', 'de', 'ar', 'fa', 'ja', 'ko', 'fr', '', undefined]) {
      expect(isChineseLangCode(code), String(code)).toBe(false);
    }
  });

  test('offline loadLocalLangPack("zh-hans") provides complete Simplified Chinese pack', async() => {
    const pack = await I18n.loadLocalLangPack('zh-hans');
    expect(pack.lang_code).toBe('zh-hans');
    const map = new Map(pack.strings.map((s) => [s.key, s]));
    expect((map.get('Experimental.Title') as any)?.value).toBe(zhHansSupplement['Experimental.Title']);
    expect((map.get('Wallet.Title') as any)?.value || (map.get('Wallet.Unavailable') as any)?.value).toBeTruthy();
    expect((map.get('Drive.Settings') as any)?.value).toBe(downloadsZh['Drive.Settings']);
    expect(pack.countries.countries.find((c) => c.iso2 === 'CN')?.name).toBe('中国');
  });

  test('preserves existing server Chinese translations and fills missing keys', async() => {
    vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => {});
    const setSpy = vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);
    const oldCachedPack: LangPackDifference = {
      _: 'langPackDifference',
      lang_code: 'classic-zh-cn',
      from_version: 0,
      version: 10,
      strings: [
        {_: 'langPackString', key: 'Cancel', value: '已有自定义中文取消'},
        {_: 'langPackString', key: 'Popup.OpenInGoogleMaps', value: SERVER_UNTRANSLATED_ENGLISH_KEYS['Popup.OpenInGoogleMaps']},
        {_: 'langPackString', key: 'Login.QR.Title', value: '便携测试 · 扫码登录'}
      ]
    };
    vi.spyOn(commonStateStorage, 'get').mockResolvedValueOnce(oldCachedPack as any);

    await I18n.getCacheLangPackAndApply();

    // Existing Chinese strings are NEVER overwritten
    expect(I18n.format('Cancel' as LangPackKey, true)).toBe('已有自定义中文取消');
    expect(I18n.format('Login.QR.Title' as LangPackKey, true)).toBe('便携测试 · 扫码登录');
    // Missing keys and server-untranslated English keys get Simplified Chinese fallback
    expect(I18n.format('Experimental.Title' as LangPackKey, true)).toBe(zhHansSupplement['Experimental.Title']);
    expect(I18n.format('Popup.OpenInGoogleMaps' as LangPackKey, true)).toBe(zhHansSupplement['Popup.OpenInGoogleMaps']);
    // Fork downloadsZh works even on non-zh-prefixed codes like classic-zh-cn
    expect(I18n.format('Drive.Settings' as LangPackKey, true)).toBe(downloadsZh['Drive.Settings']);
    expect(setSpy).toHaveBeenCalled();
  });

  test('uses lowercase tg instead of Telegram in all visible Guangya Drive strings and migrates stale cache', async() => {
    const checkMap = (map: Record<string, any>) => Object.entries(map)
    .filter(([key, value]) => key.startsWith('Drive.') && !key.endsWith('.SearchKeywords') && typeof(value) === 'string')
    .filter(([, value]) => /telegram/i.test(value));

    expect(checkMap(lang)).toEqual([]);
    expect(checkMap(downloadsZh)).toEqual([]);

    vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => {});
    const setSpy = vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);
    const staleEnglishPack: LangPackDifference = {
      _: 'langPackDifference',
      lang_code: 'en',
      from_version: 0,
      version: 10,
      strings: [
        {_: 'langPackString', key: 'Transfers.ResetTransfer', value: 'Reset'},
        {_: 'langPackString', key: 'Downloads.ActiveTab', value: 'Active'},
        {_: 'langPackString', key: 'Drive.OrderCompletion', value: 'As files finish'},
        {_: 'langPackString', key: 'Drive.DeleteCompletedDownloadsHint', value: 'Hint'},
        {_: 'langPackString', key: 'DocumentViewer.DownloadRequested', value: 'Requested'},
        {_: 'langPackString', key: 'Drive.ExportTelegram', value: 'Transfer to Telegram'},
        {_: 'langPackString', key: 'Drive.TelegramSettings', value: 'Telegram Settings'}
      ]
    };
    vi.spyOn(commonStateStorage, 'get').mockResolvedValueOnce(staleEnglishPack as any);

    await I18n.getCacheLangPackAndApply();
    expect(I18n.format('Drive.ExportTelegram', true)).toBe('Transfer to tg');
    expect(I18n.format('Drive.TelegramSettings', true)).toBe('tg Settings');
    expect(I18n.format('Drive.TelegramFolder', true)).toBe('tg transfer folder');
    expect(setSpy).toHaveBeenCalled();
  });
});
