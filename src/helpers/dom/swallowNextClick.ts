import cancelEvent from '@helpers/dom/cancelEvent';
import {attachClickEvent} from '@helpers/dom/clickEvent';
import IS_TOUCH_SUPPORTED from '@environment/touchSupport';

/**
 * Swallows the click that ends a gesture - a drag, a held press - so that what the press began on is
 * not clicked as well. That click lands on the common ancestor of the press and the release rather
 * than on either element, so it has to get past the moved-since-mousedown guard (`ignoreMove`). A
 * release that makes no click leaves nothing behind: the next press, of the mouse or a key, drops the
 * swallow.
 */
export default function swallowNextClick(target: HTMLElement | Window) {
  const doc = 'document' in target ? target.document : target.ownerDocument;
  if(IS_TOUCH_SUPPORTED) {
    const captureOpts: AddEventListenerOptions = {capture: true, passive: false};
    const disarmOpts: AddEventListenerOptions = {capture: true, once: true};
    const disarm = () => {
      target.removeEventListener('mousedown', onMouseDown, captureOpts);
      target.removeEventListener('click', onClick, captureOpts);
      doc.removeEventListener('pointerdown', disarm, disarmOpts);
      doc.removeEventListener('keydown', disarm, disarmOpts);
    };
    const onMouseDown = (e: Event) => {
      cancelEvent(e);
      target.removeEventListener('mousedown', onMouseDown, captureOpts);
    };
    const onClick = (e: Event) => {
      disarm();
      cancelEvent(e);
    };
    target.addEventListener('mousedown', onMouseDown, captureOpts);
    target.addEventListener('click', onClick, captureOpts);
    doc.addEventListener('pointerdown', disarm, disarmOpts);
    doc.addEventListener('keydown', disarm, disarmOpts);
    return;
  }

  const detach = attachClickEvent(target, cancelEvent, {capture: true, once: true, passive: false, ignoreMove: true});
  doc.addEventListener('mousedown', detach, {capture: true, once: true});
  doc.addEventListener('keydown', detach, {capture: true, once: true});
}
