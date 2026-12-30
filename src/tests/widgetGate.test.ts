import {afterEach, expect, test, vi} from 'vitest';
import {isWidgetRenderingEnabled, whenWidgetRenderingEnabled} from '@lib/widgetSandbox/payload';
import {resolveWidgetTransport} from '@lib/widgetSandbox/runtime';

const getAppConfig = vi.hoisted(() => vi.fn());
vi.mock('@lib/apiManagerProxy', () => ({default: {getAppConfig}}));
vi.mock('@lib/langPack', () => ({default: {}}));

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem('tweb-widgets');
  getAppConfig.mockReset();
});

test('auto keeps widget work off the page when workers are available', () => {
  vi.stubGlobal('Worker', class {});
  expect(resolveWidgetTransport()).toBe('worker');
  vi.stubGlobal('Worker', undefined);
  expect(resolveWidgetTransport()).toBe('inline');
});

test.each([true, false])('server switch is respected before starting, disabled=%s', async(disabled) => {
  const config = {web_widgets_disabled: disabled};
  getAppConfig.mockReturnValue(config);
  expect(isWidgetRenderingEnabled()).toBe(!disabled);
  expect(whenWidgetRenderingEnabled()).toBe(!disabled);
  getAppConfig.mockResolvedValue(config);
  expect(await whenWidgetRenderingEnabled()).toBe(!disabled);
});

test('a local opt-out wins even if app config is unavailable', async() => {
  localStorage.setItem('tweb-widgets', '0');
  getAppConfig.mockReturnValue({});
  expect(isWidgetRenderingEnabled()).toBe(false);
  getAppConfig.mockRejectedValue(new Error('offline'));
  expect(await whenWidgetRenderingEnabled()).toBe(false);
});
