import {StandardLonghandPropertiesHyphen} from 'csstype';
import {Accessor} from 'solid-js';
import useGlobalDocumentEvent from '@helpers/useGlobalDocumentEvent';
import {requestRAF} from '@helpers/solid/requestRAF';
import {useIsCleaned} from '@hooks/useIsCleaned';


export type SwipeDirectiveArgs = {
  globalCursor?: Accessor<StandardLonghandPropertiesHyphen['cursor']>;
  onStart?: (e: PointerEvent | TouchEvent) => void;
  onMove?: (xDiff: number, yDiff: number, e: PointerEvent | TouchEvent) => void;
  onEnd?: (xDiff: number, yDiff: number, e: PointerEvent | TouchEvent) => void;
};

declare module 'solid-js' {
  namespace JSX {
    interface Directives {
      swipe: SwipeDirectiveArgs;
    }
  }
}

export default function swipe(element: HTMLElement, args: Accessor<SwipeDirectiveArgs>) {
  const isCleaned = useIsCleaned();

  let isDragging = false;
  let initialX: number, initialY: number;

  const getDiffPointer = (e: PointerEvent) => [
    e.clientX - initialX,
    e.clientY - initialY
  ] as const;

  function handleStart(e: PointerEvent | TouchEvent, x: number, y: number) {
    if(isDragging) return;
    isDragging = true;
    initialX = x;
    initialY = y;

    const {onStart, globalCursor} = args();
    onStart?.(e);

    if(globalCursor) {
      element.ownerDocument.body.style.setProperty('cursor', globalCursor(), 'important');
      element.style.setProperty('cursor', globalCursor(), 'important');
    }
  }

  let isRAFing = false;
  let callback: () => void;

  function handleMove(e: PointerEvent | TouchEvent, diff: readonly [number, number]) {
    if(!isDragging) return;

    callback = () => {
      const {onMove} = args();
      onMove?.(...diff, e);
    };

    if(isRAFing) return;

    isRAFing = true;
    requestRAF(() => {
      isRAFing = false;
      if(!isDragging || isCleaned()) return;

      callback();
    })
  }

  function handleEnd(e: PointerEvent | TouchEvent, diff: readonly [number, number]) {
    if(!isDragging) return;

    const {onEnd, globalCursor} = args();
    onEnd?.(...diff, e);
    if(globalCursor) {
      element.ownerDocument.body.style.removeProperty('cursor');
      element.style.removeProperty('cursor');
    }

    isDragging = false;
    isRAFing = false;
    initialX = initialY = undefined;
  }

  let activePointerId: number;

  element.addEventListener('pointerdown', (e) => {
    if(!e.isPrimary) return;
    activePointerId = e.pointerId;
    handleStart(e, e.clientX, e.clientY);
  });

  useGlobalDocumentEvent('pointermove', (e) => {
    if(e.pointerId !== activePointerId) return;
    handleMove(e, getDiffPointer(e));
  });

  useGlobalDocumentEvent('pointerup', (e) => {
    if(e.pointerId !== activePointerId) return;
    activePointerId = undefined;
    handleEnd(e, getDiffPointer(e));
  });

  useGlobalDocumentEvent('pointercancel', (e) => {
    if(e.pointerId !== activePointerId) return;
    activePointerId = undefined;
    handleEnd(e, getDiffPointer(e));
  });
}
