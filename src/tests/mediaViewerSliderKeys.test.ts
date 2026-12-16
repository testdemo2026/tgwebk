import '@/tests/helpers/a11yLayer';
import {IntersectionObserverMock} from '@/tests/mocks/intersectionObserver';
import pressKey from '@/tests/helpers/pressKey';

let Base: typeof import('@components/mediaViewer/base')['default'];

beforeAll(async() => {
  vi.stubGlobal('IntersectionObserver', IntersectionObserverMock);
  vi.stubGlobal('fetch', vi.fn(async() => new Response('', {status: 404})));
  ({default: Base} = await import('@components/mediaViewer/base'));
});

function createViewer() {
  const viewer = new (Base as any)({current: undefined}, []) as any;
  const next = vi.spyOn(viewer.buttons.next, 'click');
  const prev = vi.spyOn(viewer.buttons.prev, 'click');
  viewer.setGlobalListeners();
  return {viewer, next, prev};
}

const keys = {ltr: {next: 'ArrowRight', previous: 'ArrowLeft'}};

function slider(attributes: Record<string, string> = {type: 'range'}) {
  const element = document.createElement('input');
  Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
  document.body.append(element);
  return element;
}

afterEach(() => {
  document.body.replaceChildren();
});

test('an arrow on a focused slider steps the slider, it does not page the media', () => {
  const {viewer, next, prev} = createViewer();
  const event = pressKey(slider(), keys.ltr.next);
  pressKey(slider(), keys.ltr.previous);
  pressKey(slider({role: 'slider'}), keys.ltr.next);
  expect(next).not.toHaveBeenCalled();
  expect(prev).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
  viewer.removeGlobalListeners();
});

test('an arrow elsewhere still pages the media', () => {
  const {viewer, next, prev} = createViewer();
  const right = pressKey(document.body, keys.ltr.next);
  pressKey(slider({type: 'text'}), keys.ltr.previous);
  expect(next).toHaveBeenCalledTimes(1);
  expect(prev).toHaveBeenCalledTimes(1);
  expect(right.defaultPrevented).toBe(true);
  viewer.removeGlobalListeners();
});

test('detached media uses native close and switches the actions for each slide', () => {
  const viewer = new (Base as any)({current: undefined}, []);
  viewer.updateWindowTools(true, false, true);
  expect(viewer.buttons.close.classList.contains('hide')).toBe(false);
  expect(viewer.windowTools).toBeUndefined();

  viewer.viewerWindowHandle = {window, document};
  viewer.updateWindowTools(true, false, true);
  const {copy, fullscreen, zoomOut, fit} = viewer.windowTools;
  expect(viewer.buttons.close.classList.contains('hide')).toBe(true);
  expect(viewer.buttons['mobile-close'].classList.contains('hide')).toBe(true);
  expect(viewer.wholeDiv.classList.contains('is-external-window')).toBe(true);
  expect(fullscreen.classList.contains('hide')).toBe(false);
  expect(copy.classList.contains('hide')).toBe(false);
  const imageLabel = copy.title;
  zoomOut.click();
  expect(viewer.transform.scale).toBe(0.5);
  expect(viewer.wholeDiv.querySelector('[role="status"]').textContent).toContain('50%');
  expect(zoomOut.disabled).toBe(true);
  fit.click();
  expect(viewer.transform.scale).toBe(1);
  expect(zoomOut.disabled).toBe(false);

  viewer.updateWindowTools(true, true, true);
  expect(viewer.wholeDiv.querySelector('[role="status"]')).toBeNull();
  expect(copy.title).not.toBe(imageLabel);
  expect(copy.disabled).toBe(true);
  expect(fullscreen.classList.contains('hide')).toBe(true);
  viewer.updateWindowTools(false, true, true);
  expect(copy.classList.contains('hide')).toBe(true);
  expect(viewer.wholeDiv.classList.contains('is-external-window')).toBe(false);
});
