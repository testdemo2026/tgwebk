import type ListenerSetter from '@helpers/listenerSetter';
import IS_TOUCH_SUPPORTED from '@environment/touchSupport';
import {TOUCH_MOVE_SLOP} from '@helpers/dom/touchHold';

export default function handleScrollSideEvent(elem: HTMLElement, side: 'top' | 'bottom', callback: () => void, listenerSetter: ListenerSetter) {
  if(IS_TOUCH_SUPPORTED) {
    let lastY: number;
    const options = {passive: true};
    listenerSetter.add(elem)('touchstart', (e) => {
      if(e.touches.length > 1) {
        onTouchEnd();
        return;
      }

      lastY = e.touches[0].clientY;

      listenerSetter.add(elem)('touchmove', onTouchMove, options);
      listenerSetter.add(elem)('touchend', onTouchEnd, options);
      listenerSetter.add(elem)('touchcancel', onTouchEnd, options);
    }, options);

    const onTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if(!touch) return;
      const clientY = touch.clientY;
      const deltaY = lastY - clientY;
      if(Math.abs(deltaY) < TOUCH_MOVE_SLOP) {
        return;
      }

      const isDown = deltaY > 0;
      if(side === 'bottom' && isDown) callback();
      else if(side === 'top' && !isDown) callback();
      lastY = clientY;
      // alert('isDown: ' + !!isDown);
    };

    const onTouchEnd = () => {
      listenerSetter.removeManual(elem, 'touchmove', onTouchMove, options);
      listenerSetter.removeManual(elem, 'touchend', onTouchEnd, options);
      listenerSetter.removeManual(elem, 'touchcancel', onTouchEnd, options);
    };
  } else {
    listenerSetter.add(elem)('wheel', (e) => {
      const isDown = e.deltaY > 0;
      // this.log('wheel', e, isDown);
      if(side === 'bottom' && isDown) callback();
      else if(side === 'top' && !isDown) callback();
    }, {passive: true});
  }
}
