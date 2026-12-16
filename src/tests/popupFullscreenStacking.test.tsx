/*
 * A popup that sits underneath an overlay (such as a media viewer opened from a drive popup) must not
 * jump into that overlay's fullscreen video player, nor be re-appended above the overlay on exit.
 * A popup opened while fullscreen is already active still mounts inside the fullscreen element.
 */
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi} from 'vitest';
import {closePopups, settlePopups} from '@/tests/mocks/popupTimers';
import PopupElement, {createPopup} from '@components/popups/indexTsx';

function setFullScreen(element: Element | null) {
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    value: element
  });
  document.body.dispatchEvent(new Event('fullscreenchange'));
}

describe('popup fullscreen stacking', () => {
  const originalExitFullscreen = document.exitFullscreen;

  beforeAll(() => {
    Element.prototype.checkVisibility = () => true;
  });

  afterAll(() => {
    delete Element.prototype.checkVisibility;
  });

  beforeEach(() => {
    vi.useFakeTimers();
    setFullScreen(null);
  });

  afterEach(async() => {
    setFullScreen(null);
    document.exitFullscreen = originalExitFullscreen;
    await closePopups();
    document.body.replaceChildren();
  });

  test('a popup underneath a media viewer stays out of its fullscreen video player', async() => {
    createPopup(() => (
      <PopupElement class="drive-popup">
        <PopupElement.Body>drive</PopupElement.Body>
      </PopupElement>
    ));
    await settlePopups();

    const drivePopup = document.body.querySelector('.drive-popup') as HTMLElement;
    expect(drivePopup).toBeTruthy();

    const viewer = document.createElement('div');
    viewer.className = 'media-viewer-whole';
    const player = document.createElement('div');
    player.className = 'ckin__player';
    viewer.append(player);
    document.body.append(viewer);

    setFullScreen(player);
    expect(player.contains(drivePopup)).toBe(false);
    expect(drivePopup.compareDocumentPosition(viewer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    setFullScreen(null);
    expect(drivePopup.compareDocumentPosition(viewer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('a popup opened while a video is fullscreen still mounts inside the fullscreen player', async() => {
    const viewer = document.createElement('div');
    viewer.className = 'media-viewer-whole';
    const player = document.createElement('div');
    player.className = 'ckin__player';
    viewer.append(player);
    document.body.append(viewer);

    setFullScreen(player);

    createPopup(() => (
      <PopupElement class="over-fullscreen-popup">
        <PopupElement.Body>confirm</PopupElement.Body>
      </PopupElement>
    ));
    await settlePopups();

    const overPopup = document.body.querySelector('.over-fullscreen-popup') as HTMLElement;
    expect(overPopup).toBeTruthy();
    expect(player.contains(overPopup)).toBe(true);

    setFullScreen(null);
    expect(player.contains(overPopup)).toBe(false);
    expect(viewer.compareDocumentPosition(overPopup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('a popup underneath a media viewer does not cancel fullscreen on a direct video element', async() => {
    const exitFullscreen = vi.fn(() => Promise.resolve());
    document.exitFullscreen = exitFullscreen;

    createPopup(() => (
      <PopupElement class="drive-popup">
        <PopupElement.Body>drive</PopupElement.Body>
      </PopupElement>
    ));
    await settlePopups();

    const viewer = document.createElement('div');
    const video = document.createElement('video');
    viewer.append(video);
    document.body.append(viewer);

    setFullScreen(video);
    expect(exitFullscreen).not.toHaveBeenCalled();
  });
});
