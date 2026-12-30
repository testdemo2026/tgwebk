import {batch, createEffect, createSignal, onCleanup, onMount, Show} from 'solid-js';
import {render} from 'solid-js/web';

import ListenerSetter from '@helpers/listenerSetter';
import {bindActiveWindowListener, getAppWindow} from '@helpers/appWindow';
import appMediaPlaybackController from '@components/appMediaPlaybackController';
import {IconTsx} from '@components/iconTsx';
import clamp from '@helpers/number/clamp';
import keepLeftToRight from '@helpers/dom/keepLeftToRight';
import {IS_MOBILE} from '@environment/userAgent';

import {i18n} from '@lib/langPack';
import classNames from '@helpers/string/classNames';

type SpeedDragHandlerProps = {
  video: HTMLVideoElement;
  onShowSpeed: () => void;
  onHideSpeed: () => void;
};

type InternalSpeedDragHandlerProps = SpeedDragHandlerProps & {
  controlsRef: (value: SpeedDragHandlerControls) => void;
};

type SpeedDragHandlerControls = {
  isChangingSpeed: () => boolean;
};


const HIDE_TIP_MOUSE_MOVE_THRESHOLD = 2;
const SHOW_TIP_TIMEOUT = 200;
const HIDE_TIP_TIMEOUT = 1500;

const SPEED_PER_PX = 1 / 100;
const SPEED_MULTIPLIER_WHEN_BELOW_ONE = 0.2;
const MAX_SPEED = 5;
const MIN_SPEED = 0.2;


export function SpeedDragHandler(props: InternalSpeedDragHandlerProps) {
  const [currentSpeed, setCurrentSpeed] = createSignal(appMediaPlaybackController.playbackRate);

  const [showSpeed, setShowSpeed] = createSignal(false);
  const [hideSpeedTip, setHideSpeedTip] = createSignal(true);
  const [mouseCoords, setMouseCoords] = createSignal<[number, number]>([0, 0]);

  const controls: SpeedDragHandlerControls = {
    isChangingSpeed: () => showSpeed()
  };
  props.controlsRef(controls);

  let speedTipRef: HTMLDivElement;

  const listenerSetter = new ListenerSetter();

  onMount(() => {
    const getOwnerWin = () => props.video.ownerDocument?.defaultView || window;
    let initialMousePosition: [number, number];
    let showTimeout = 0;
    let showTimeoutWin: Window;
    let speedActive = false;
    let initialSpeed = 1;
    let additionalSpeed = 0;

    const clearShowTimeout = () => {
      if(showTimeout) {
        (showTimeoutWin || window).clearTimeout(showTimeout);
        showTimeout = 0;
        showTimeoutWin = undefined;
      }
    };

    function show() {
      const rect = props.video.getBoundingClientRect();
      speedActive = true;

      batch(() => {
        setShowSpeed(true);
        setMouseCoords([
          initialMousePosition[0] - rect.left,
          initialMousePosition[1] - rect.top
        ]);
      });

      if(additionalSpeed) {
        appMediaPlaybackController.playbackRate = Math.min(initialSpeed + additionalSpeed, MAX_SPEED);
      }

      const win = getOwnerWin();
      win.setTimeout(() => {
        if(!speedTipRef) return;
        const speedTipRect = speedTipRef.getBoundingClientRect();
        if(
          speedTipRect.left < rect.left ||
          speedTipRect.top < rect.top ||
          speedTipRect.right > rect.right ||
          speedTipRect.bottom > rect.bottom
        ) {
          setHideSpeedTip(true);
        } else {
          setHideSpeedTip(false);
        }

        win.setTimeout(() => {
          if(!hideSpeedTip()) setHideSpeedTip(true);
        }, HIDE_TIP_TIMEOUT);
      }, 0);
    }

    listenerSetter.add(props.video)('pointerdown', (e) => {
      if(props.video.paused || !e.isPrimary || e.button !== 0) {
        clearShowTimeout();
        initialMousePosition = undefined;
        return;
      }

      initialMousePosition = [e.clientX, e.clientY];
      initialSpeed = appMediaPlaybackController.playbackRate;
      speedActive = false;

      if(!IS_MOBILE && areSpeedsEqual(initialSpeed, 1)) {
        additionalSpeed = 1;
      }
      if(IS_MOBILE) {
        additionalSpeed = initialSpeed;
      }

      clearShowTimeout();
      showTimeoutWin = getOwnerWin();
      showTimeout = showTimeoutWin.setTimeout(() => {
        showTimeout = 0;
        show();
      }, SHOW_TIP_TIMEOUT);
    });

    // The drag (speed change) and release (revert) track on the video's own window — a detached
    // desktop viewer window has its own realm, while the main/PiP window follows `bindActiveWindowListener`.
    const onPointerMove = (e: PointerEvent) => {
      if(!initialMousePosition) return;

      const moveX = e.clientX - initialMousePosition[0];
      const move = Math.hypot(
        moveX,
        e.clientY - initialMousePosition[1]
      );

      // Do not hijack playback speed on swipes, pinches, or hand movement before the hold activates
      // (applies on mobile/Android too so swiping or zooming never misfires 2x playback!).
      if(!speedActive) {
        if(move > 16) {
          clearShowTimeout();
          initialMousePosition = undefined;
          additionalSpeed = 0;
        }
        return;
      }

      if(IS_MOBILE) return;

      const startSpeed = initialSpeed + additionalSpeed;
      const changedSpeed = moveX * SPEED_PER_PX;

      let newSpeed: number;

      if(startSpeed < 1) {
        const borrowedUnits = Math.min((1 - startSpeed) / SPEED_MULTIPLIER_WHEN_BELOW_ONE, changedSpeed);

        newSpeed = startSpeed +
          borrowedUnits * SPEED_MULTIPLIER_WHEN_BELOW_ONE +
          Math.max(0, changedSpeed - borrowedUnits);
        //
      } else if(startSpeed + changedSpeed < 1) {
        newSpeed = 1 - (1 - startSpeed - changedSpeed) * SPEED_MULTIPLIER_WHEN_BELOW_ONE;
      } else {
        newSpeed = startSpeed + changedSpeed;
      }

      newSpeed = clamp(newSpeed, MIN_SPEED, MAX_SPEED);

      if(!areSpeedsEqual(appMediaPlaybackController.playbackRate, newSpeed)) {
        appMediaPlaybackController.playbackRate = newSpeed;
      }

      if(!initialMousePosition || hideSpeedTip()) return;

      if(move > HIDE_TIP_MOUSE_MOVE_THRESHOLD) {
        setHideSpeedTip(true);
        clearShowTimeout();
        setShowSpeed(true);
      };
    };

    const onPointerEnd = () => {
      if(!initialMousePosition) return;

      clearShowTimeout();
      const wasActive = speedActive;
      speedActive = false;
      batch(() => {
        setHideSpeedTip(true);
        setShowSpeed(false);
        setMouseCoords([0, 0]);
      });
      initialMousePosition = undefined;

      if(wasActive && additionalSpeed) {
        appMediaPlaybackController.playbackRate = initialSpeed;
      }
      additionalSpeed = 0;
    };

    const ownerWin = props.video.ownerDocument?.defaultView;
    const isDetached = ownerWin && ownerWin !== getAppWindow();
    let disposePointerMove: () => void;
    let disposePointerUp: () => void;
    let disposePointerCancel: () => void;
    if(isDetached) {
      listenerSetter.add(ownerWin)('pointermove', onPointerMove);
      listenerSetter.add(ownerWin)('pointerup', onPointerEnd);
      listenerSetter.add(ownerWin)('pointercancel', onPointerEnd);
    } else {
      disposePointerMove = bindActiveWindowListener((w) => w, 'pointermove', onPointerMove);
      disposePointerUp = bindActiveWindowListener((w) => w, 'pointerup', onPointerEnd);
      disposePointerCancel = bindActiveWindowListener((w) => w, 'pointercancel', onPointerEnd);
    }

    listenerSetter.add(appMediaPlaybackController)('playbackParams', () => {
      setCurrentSpeed(appMediaPlaybackController.playbackRate);
    });

    onCleanup(() => {
      clearShowTimeout();
      disposePointerMove?.();
      disposePointerUp?.();
      disposePointerCancel?.();
    });
  });

  createEffect(() => {
    if(showSpeed()) {
      props.onShowSpeed();
      if(props.video) {
        const win = props.video.ownerDocument?.defaultView || window;
        props.video.dataset.startedChangingSpeed = 'true';
        props.video.dataset.wasChangingSpeed = 'true';
        win.setTimeout(() => {
          delete props.video.dataset.startedChangingSpeed;
        }, 100);
      }

      onCleanup(() => {
        props.onHideSpeed();

        if(props.video) {
          const win = props.video.ownerDocument?.defaultView || window;
          win.setTimeout(() => {
            delete props.video.dataset.wasChangingSpeed;
          }, 100);
        }
      });
    }
  });

  onCleanup(() => {
    listenerSetter.removeAll();
  });

  const formattedSpeed = () => currentSpeed().toFixed(1).replace(/\.0$/, '');

  return (
    <Show when={showSpeed()}>
      <div
        class="speed-drag-handler__speed"
        style={{
          '--animation-duration-multiplier': currentSpeed()
        }}
      >
        <div class="speed-drag-handler__speed-number">
          {formattedSpeed()}x
        </div>
        <div class="speed-drag-handler__speed-arrows">
          <SpeedArrowRight />
          <SpeedArrowRight class="speed-drag-handler__speed-arrow-right-last" />
        </div>
      </div>

      <div
        ref={speedTipRef}
        class="speed-drag-handler__speed-tip"
        classList={{
          'speed-drag-handler__speed-tip--visible': !hideSpeedTip() && !IS_MOBILE
        }}
        style={{
          '--left': mouseCoords()[0] + 'px',
          '--top': mouseCoords()[1] + 'px'
        }}
      >
        <div class="speed-drag-handler__speed-tip-arrows">
          <IconTsx icon="arrow_prev" />
          <IconTsx icon="arrow_next" />
        </div>
        <div class="speed-drag-handler__speed-tip-description" dir="auto">
          {i18n('PlaybackRateDragTip')}
        </div>
      </div>
    </Show>
  );
}


export function createSpeedDragHandler(props: SpeedDragHandlerProps) {
  const element = document.createElement('div');
  // * a drag to the right plays faster in an RTL layout too, and the arrows say so: playback is not mirrored
  keepLeftToRight(element);
  let controls: SpeedDragHandlerControls;

  const dispose = render(
    () => (
      <SpeedDragHandler
        controlsRef={(value) => {
          controls = value
        }}
        {...props}
      />
    ),
    element
  );

  return {
    element,
    get controls() {
      return controls;
    },
    dispose
  };
}

function areSpeedsEqual(a: number, b: number) {
  return a.toFixed(1) === b.toFixed(1);
}

function SpeedArrowRight(props: {class?: string}) {
  return (
    <svg class={classNames('speed-drag-handler__speed-arrow-right', props.class)} width="8" height="11" viewBox="0 0 8 11" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path opacity="0.7" d="M0 1.5V9.5C0 10.324 0.940764 10.7944 1.6 10.3L6.93333 6.3C7.46667 5.9 7.46667 5.1 6.93333 4.7L1.6 0.7C0.940764 0.205573 0 0.675955 0 1.5Z" fill="currentColor"/>
    </svg>
  );
}
