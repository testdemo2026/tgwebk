import SwipeHandler, {SwipeHandlerOptions} from '@components/swipeHandler';
import IS_TOUCH_SUPPORTED from '@environment/touchSupport';
import cancelEvent from '@helpers/dom/cancelEvent';
import findUpClassName from '@helpers/dom/findUpClassName';
import isSwipingBackSafari from '@helpers/dom/isSwipingBackSafari';
import {TOUCH_MOVE_SLOP} from '@helpers/dom/touchHold';

export type SwipeHandlerHorizontalOptions = SwipeHandlerOptions & {
  // xThreshold?: number
  // how far a gesture goes before its axis is decided: a mouse's first move is a pixel or two,
  // as often down as sideways
  axisThreshold?: number,
  // optional allowed swipe direction (post-negation xDiff: >0 = swipe left, <0 = swipe right)
  direction?: 'left' | 'right' | 'both'
};

export default function handleHorizontalSwipe(options: SwipeHandlerHorizontalOptions) {
  let cancelY = false, hadMove = false;
  const axisThreshold = options.axisThreshold ?? (IS_TOUCH_SUPPORTED ? TOUCH_MOVE_SLOP : 0);
  const direction = options.direction ?? 'both';
  return new SwipeHandler({
    ...options,
    verifyTouchTarget: (e) => {
      return !findUpClassName(e.target, 'progress-line') &&
        !isSwipingBackSafari(e as any as TouchEvent) &&
        (options.verifyTouchTarget ? options.verifyTouchTarget(e) : true);
    },
    onSwipe: (xDiff, yDiff, e) => {
      xDiff *= -1;
      yDiff *= -1;

      if(!cancelY && Math.abs(yDiff) > 20) {
        return true;
      }

      if(!cancelY && Math.max(Math.abs(xDiff), Math.abs(yDiff)) < axisThreshold) {
        return;
      }

      if(!cancelY) {
        if(Math.abs(xDiff) > Math.abs(yDiff)) {
          if(
            (direction === 'left' && xDiff < 0) ||
            (direction === 'right' && xDiff > 0)
          ) {
            return true;
          }
          cancelEvent(e as any as Event);
          cancelY = true;
        } else if(Math.abs(yDiff) > Math.abs(xDiff)) {
          return true;
        } else {
          return;
        }
      } else {
        cancelEvent(e as any as Event);
      }

      /* if(!cancelY && options.xThreshold !== undefined && xDiff >= options.xThreshold) {
        cancelY = true;
      } */

      hadMove = true;
      return options.onSwipe(xDiff, yDiff, e);
    },
    onReset: () => {
      if(hadMove) options.onReset?.();
      cancelY = hadMove = false;
    },
    cancelEvent: false // cannot use cancelEvent on Safari iOS because scroll will be canceled too
  });
}
