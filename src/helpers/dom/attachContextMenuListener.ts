import IS_TOUCH_SUPPORTED from '@environment/touchSupport';
import contextMenuController from '@helpers/contextMenuController';
import ListenerSetter, {ListenerOptions} from '@helpers/listenerSetter';
import cancelEvent from '@helpers/dom/cancelEvent';
import cancelClickOrNextIfNotClick from '@helpers/dom/cancelClickOrNextIfNotClick';
import getRectMiddle from '@helpers/dom/getRectMiddle';
import {TOUCH_HOLD_DURATION, TOUCH_MOVE_SLOP} from '@helpers/dom/touchHold';
import Modes from '@config/modes';

let _cancelContextMenuOpening = false, _cancelContextMenuOpeningTimeout = 0;
export function cancelContextMenuOpening() {
  if(_cancelContextMenuOpeningTimeout) {
    clearTimeout(_cancelContextMenuOpeningTimeout);
  }

  _cancelContextMenuOpeningTimeout = window.setTimeout(() => {
    _cancelContextMenuOpeningTimeout = 0;
    _cancelContextMenuOpening = false;
  }, TOUCH_HOLD_DURATION);

  _cancelContextMenuOpening = true;
}

export function attachContextMenuListener({
  element,
  callback,
  listenerSetter,
  listenerOptions
}: {
  element: HTMLElement,
  callback: (e: TouchEvent | MouseEvent) => any,
  listenerSetter?: ListenerSetter,
  listenerOptions?: ListenerOptions
}) {
  const add = listenerSetter ? listenerSetter.add(element) : element.addEventListener.bind(element);
  const remove = listenerSetter ? listenerSetter.removeManual.bind(listenerSetter, element) : element.removeEventListener.bind(element);

  if(Modes.a11y) add('keydown', (event: KeyboardEvent) => {
    if(event.defaultPrevented || event.repeat ||
      event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const target = event.target as HTMLElement;
    if(target.closest('input, textarea, [contenteditable="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = target.getBoundingClientRect();
    const win = target.ownerDocument.defaultView;
    target.dispatchEvent(new win.MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      ...getRectMiddle(rect)
    }));
  });

  // On ALL touch devices (iOS AND Android/Android WebView — where `user-select: none` suppresses
  // native `contextmenu` events on long-press), run a unified 400ms touchstart long-press state
  // machine with 10px slop, native contextmenu suppression, and touchend/click-through cancellation.
  if(IS_TOUCH_SUPPORTED || listenerOptions) {
    // Still handle desktop/hybrid mouse right-clicks (button === 2) and keyboard synthetic contextmenu.
    add('contextmenu', (event: MouseEvent) => {
      if(_cancelContextMenuOpening) {
        cancelEvent(event);
        return;
      }
      const isKeyboardSynthetic = Modes.a11y && !event.isTrusted && event.button === 0;
      const isMouseRightClick = event.button === 2;
      if(isKeyboardSynthetic || isMouseRightClick || !IS_TOUCH_SUPPORTED) {
        callback(event);
      }
    }, listenerOptions);
    let timeout: number;
    let startX = 0, startY = 0;

    const options: AddEventListenerOptions = {
      ...(typeof(listenerOptions) === 'object' ? listenerOptions : {capture: !!listenerOptions}),
      capture: true,
      passive: true
    };
    const touchStartOptions: AddEventListenerOptions = {
      ...(typeof(listenerOptions) === 'object' ? listenerOptions : {capture: !!listenerOptions}),
      passive: true
    };

    const onCancel = () => {
      clearTimeout(timeout);
      // @ts-ignore
      remove('touchmove', onTouchMove, options);
      // @ts-ignore
      remove('touchend', onCancel, options);
      // @ts-ignore
      remove('touchcancel', onCancel, options);
    };

    const onTouchMove = (e: TouchEvent) => {
      const touch = e.touches?.[0];
      if(!touch || Math.hypot(touch.clientX - startX, touch.clientY - startY) > TOUCH_MOVE_SLOP) {
        onCancel();
      }
    };

    const suppressNextNativeContextMenu = () => {
      const doc = element.ownerDocument;
      const suppressOpts: AddEventListenerOptions = {capture: true, passive: false};
      const cleanOpts: AddEventListenerOptions = {capture: true, passive: true};
      const cleanup = () => {
        doc.removeEventListener('contextmenu', onNativeContextMenu, suppressOpts);
        doc.removeEventListener('touchend', cleanup, cleanOpts);
        doc.removeEventListener('touchcancel', cleanup, cleanOpts);
      };
      const onNativeContextMenu = (ev: Event) => {
        cancelEvent(ev);
        cleanup();
      };
      doc.addEventListener('contextmenu', onNativeContextMenu, suppressOpts);
      doc.addEventListener('touchend', cleanup, cleanOpts);
      doc.addEventListener('touchcancel', cleanup, cleanOpts);
    };

    add('touchstart', (e: TouchEvent) => {
      if(e.touches.length > 1) {
        onCancel();
        return;
      }

      const touch = e.touches[0];
      startX = touch ? touch.clientX : 0;
      startY = touch ? touch.clientY : 0;

      add('touchmove', onTouchMove, options);
      add('touchend', onCancel, options);
      add('touchcancel', onCancel, options);

      timeout = window.setTimeout(() => {
        if(_cancelContextMenuOpening) {
          onCancel();
          return;
        }

        suppressNextNativeContextMenu();
        const result = callback(e);
        onCancel();

        // Note: `touchstart` is passive so `e.preventDefault()` cannot set `e.defaultPrevented`.
        // Guard the release `touchend` + trailing synthetic `mousedown`/`click` whenever the
        // callback opened a menu, prevented default, or returned a handled value/Promise.
        if(result !== false && (contextMenuController.isOpened() || e.defaultPrevented || result !== undefined)) {
          const doc = element.ownerDocument;
          const cleanupEnd = () => {
            doc.removeEventListener('touchend', onGuardTouchEnd, {capture: true});
            doc.removeEventListener('touchcancel', cleanupEnd, {capture: true});
          };
          const onGuardTouchEnd = (ev: Event) => {
            cleanupEnd();
            cancelClickOrNextIfNotClick(ev);
          };
          doc.addEventListener('touchend', onGuardTouchEnd, {capture: true, passive: false});
          doc.addEventListener('touchcancel', cleanupEnd, {capture: true, passive: true});
        }
      }, TOUCH_HOLD_DURATION);
    }, touchStartOptions);
  } else {
    add('contextmenu', callback, listenerOptions);
  }
}
