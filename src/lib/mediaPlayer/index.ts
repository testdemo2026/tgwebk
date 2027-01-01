import appMediaPlaybackController from '@components/appMediaPlaybackController';
import {IS_APPLE_MOBILE, IS_MOBILE} from '@environment/userAgent';
import IS_TOUCH_SUPPORTED from '@environment/touchSupport';
import cancelEvent from '@helpers/dom/cancelEvent';
import {getAppWindow, getOverlayRoot} from '@helpers/appWindow';
import ListenerSetter, {Listener} from '@helpers/listenerSetter';
import {ButtonMenuItemOptionsVerifiable} from '@components/buttonMenu';
import ButtonMenuToggle from '@components/buttonMenuToggle';
import ControlsHover from '@helpers/dom/controlsHover';
import {addFullScreenListener, cancelFullScreen, getFullScreenElement, isFullScreen, requestFullScreen} from '@helpers/dom/fullScreen';
import {isClientPipOpen} from '@components/clientPip';
import {toastNew} from '@components/toast';
import toHHMMSS from '@helpers/string/toHHMMSS';
import getKnownDuration from '@helpers/getKnownDuration';
import MediaProgressLine from '@components/mediaProgressLine';
import VolumeSelector from '@components/volumeSelector';
import debounce from '@helpers/schedulers/debounce';
import overlayCounter from '@helpers/overlayCounter';
import contextMenuController from '@helpers/contextMenuController';
import Modes from '@config/modes';
import onMediaLoad from '@helpers/onMediaLoad';
import {attachClickEvent} from '@helpers/dom/clickEvent';
import playOrPlayMuted from '@helpers/dom/playOrPlayMuted';
import ButtonIcon from '@components/buttonIcon';
import Button from '@components/button';
import Icon from '@components/icon';
import setCurrentTime from '@helpers/dom/setCurrentTime';
import I18n, {i18n} from '@lib/langPack';
import iconButtonLabel from '@helpers/dom/iconButtonLabel';
import {numberThousandSplitterForWatching} from '@helpers/number/numberThousandSplitter';
import createCanvasStream from '@helpers/canvas/createCanvasStream';
import clearMediaElementSource from '@helpers/dom/clearMediaElementSource';
import {stopStreamTracks} from '@lib/calls/helpers/stopTrack';
import simulateEvent from '@helpers/dom/dispatchEvent';
import indexOfAndSplice from '@helpers/array/indexOfAndSplice';
import {VideoTimestamp} from '@components/mediaViewer/base';
import apiManagerProxy from '@lib/apiManagerProxy';
import keepLeftToRight from '@helpers/dom/keepLeftToRight';
import {Accessor, createSignal, Setter} from 'solid-js';

import {createQualityLevelsSwitchButton} from './qualityLevelsSwitchButton';
import {createPlaybackRateButton} from './playbackRateButton';
import {createSpeedDragHandler} from './speedDragHandler';
import installPlazaGestures, {type PlazaGestures} from '@lib/mediaPlayer/plazaGestures';
import {createPreview} from './preview';


export default class VideoPlayer extends ControlsHover {
  public video: HTMLVideoElement;
  protected wrapper: HTMLElement;
  protected progress: MediaProgressLine;
  protected skin: 'default';
  protected live: boolean;

  protected listenerSetter: ListenerSetter;

  protected playbackRateButton: ReturnType<typeof createPlaybackRateButton>;
  protected speedDragHandler: ReturnType<typeof createSpeedDragHandler>;
  protected qualityLevelsButton: ReturnType<typeof createQualityLevelsSwitchButton>;
  protected preview: ReturnType<typeof createPreview>;

  protected pipButton: HTMLElement;
  protected liveMenuButton: HTMLElement;
  protected toggles: HTMLElement[];
  protected mainToggle: HTMLElement;
  protected controls: HTMLElement;
  protected gradient: HTMLElement;
  public liveEl: HTMLElement;

  /* protected videoParent: HTMLElement;
  protected videoWhichChild: number; */

  protected onMenuToggle?: (open: boolean) => void;
  // Fired while the seek-bar time preview (.media-progress-line__current-time-info)
  // is shown/hidden, so the host can hide chrome that would stack with it (caption).
  protected onTimePreviewToggle?: (visible: boolean) => void;
  protected onPip?: (pip: boolean) => void;
  protected onPipClose?: () => void;
  protected onVolumeChange: VolumeSelector['onVolumeChange'];
  protected onFullScreen: (active: boolean) => void;
  protected onFullScreenToPip: () => void;
  protected fullScreenElement?: HTMLElement;
  public videoFeed?: {host: HTMLElement, bookmark: () => void};

  private windowFeedback?: (icon: Icon, text?: string, duration?: number) => void;
  protected canPause: boolean;
  protected canSeek: boolean;
  protected audio: boolean;
  protected onPrev?: () => void;
  protected onNext?: () => void;
  protected hasPrev?: boolean;
  protected hasNext?: boolean;

  protected _inPip = false;

  protected _width: number;
  protected _height: number;

  protected emptyPipVideo: HTMLVideoElement;
  protected debouncedPip: (pip: boolean) => void;
  protected debouncePipTime: number;
  public emptyPipVideoSource: CanvasImageSource;

  private keyboardOverlayDepth: number;
  protected listenKeyboardEvents: 'always' | 'fullscreen';
  protected hadContainer: boolean;
  protected useGlobalVolume: VolumeSelector['useGlobalVolume'];
  public volumeSelector: VolumeSelector;
  protected isPlaying: boolean;
  protected shouldEnableSoundOnClick: () => boolean;

  protected previewParams: Parameters<typeof createPreview>[0];
  protected previewVisible: Accessor<boolean>;
  protected previewSetVisible: Setter<boolean>;
  protected previewTime: Accessor<number>;
  protected previewSetTime: Setter<number>;

  constructor({
    video,
    container,
    play = false,
    streamable = false,
    duration,
    live,
    width,
    height,
    videoTimestamps,
    onMenuToggle,
    onTimePreviewToggle,
    onPip,
    onPipClose,
    listenKeyboardEvents,
    windowFeedback,
    plazaGestures,
    keyboardOverlayDepth = 1,
    useGlobalVolume,
    onVolumeChange,
    onFullScreen,
    onFullScreenToPip,
    fullScreenElement,
    shouldEnableSoundOnClick,
    storyboard,
    audio,
    onPrev,
    onNext,
    hasPrev,
    hasNext
  }: {
    video: HTMLVideoElement,
    container?: HTMLElement,
    play?: boolean,
    streamable?: boolean,
    duration?: number,
    live?: boolean,
    width?: number,
    height?: number,
    videoTimestamps?: VideoTimestamp[],
    onMenuToggle?: VideoPlayer['onMenuToggle'],
    onTimePreviewToggle?: VideoPlayer['onTimePreviewToggle'],
    onPip?: VideoPlayer['onPip'],
    onPipClose?: VideoPlayer['onPipClose'],
    listenKeyboardEvents?: VideoPlayer['listenKeyboardEvents'],
    windowFeedback?: VideoPlayer['windowFeedback'],
    plazaGestures?: PlazaGestures,
    keyboardOverlayDepth?: number,
    useGlobalVolume?: VolumeSelector['useGlobalVolume'],
    onVolumeChange?: VideoPlayer['onVolumeChange'],
    onFullScreen?: (active: boolean) => void,
    onFullScreenToPip?: VideoPlayer['onFullScreenToPip'],
    fullScreenElement?: HTMLElement,
    shouldEnableSoundOnClick?: VideoPlayer['shouldEnableSoundOnClick'],
    storyboard?: Parameters<typeof createPreview>[0]['storyboard'],
    audio?: boolean,
    onPrev?: () => void,
    onNext?: () => void,
    hasPrev?: boolean,
    hasNext?: boolean
  }) {
    super();

    this.video = video;
    this.video.classList.add('ckin__video');
    this.wrapper = container ?? document.createElement('div');
    this.wrapper.classList.add('ckin__player');
    this.live = live;
    this.audio = !!audio;
    this.onPrev = onPrev;
    this.onNext = onNext;
    this.hasPrev = hasPrev;
    this.hasNext = hasNext;
    if(this.audio) {
      this.wrapper.classList.add('ckin__audio');
    }
    this.canPause = !live;
    this.canSeek = !live;
    this._width = width;
    this._height = height;

    this.onMenuToggle = onMenuToggle;
    this.onTimePreviewToggle = onTimePreviewToggle;
    this.onPip = onPip;
    this.onPipClose = onPipClose;
    this.onVolumeChange = onVolumeChange;
    this.onFullScreen = onFullScreen;
    this.onFullScreenToPip = onFullScreenToPip;
    this.fullScreenElement = fullScreenElement;

    this.listenKeyboardEvents = listenKeyboardEvents;
    this.windowFeedback = windowFeedback;
    this.keyboardOverlayDepth = keyboardOverlayDepth;
    this.hadContainer = !!container;
    this.useGlobalVolume = useGlobalVolume;
    this.shouldEnableSoundOnClick = shouldEnableSoundOnClick;

    if(storyboard) {
      [this.previewVisible, this.previewSetVisible] = createSignal(false);
      [this.previewTime, this.previewSetTime] = createSignal(0);
      this.previewParams = {
        storyboard,
        visible: this.previewVisible,
        time: this.previewTime
      };
    }

    this.video.playbackRate = appMediaPlaybackController.playbackRate;

    this.listenerSetter = new ListenerSetter();

    if(!this.hadContainer) {
      video.parentNode.insertBefore(this.wrapper, video);
      this.wrapper.appendChild(video);
    }

    this.setup({
      element: this.wrapper,
      listenerSetter: this.listenerSetter,
      canHideControls: () => {
        if(this.audio) return false;
        if(this.video.paused) return false;
        if(!IS_TOUCH_SUPPORTED && this.controls?.matches(':hover')) return false;
        if(this.progress?.mousedown || this.volumeSelector?.mousedown) return false;
        if(this.playbackRateButton?.controls.isMenuOpen()) return false;
        if(this.qualityLevelsButton?.controls.isMenuOpen()) return false;

        return true;
      },
      canShowControls: () => {
        if(this.speedDragHandler?.controls.isChangingSpeed()) return false;
        return true;
      },
      showOnLeaveToClassName: ['media-viewer-caption', 'media-viewer-topbar', 'media-viewer-album-thumbs'],
      ignoreClickClassName: 'ckin__controls'
    });

    this.skin = 'default';

    this.stylePlayer(duration, plazaGestures);

    if(this.skin === 'default' && !live) {
      const controls = this.controls = this.wrapper.querySelector('.default__controls.ckin__controls') as HTMLDivElement;
      this.gradient = this.controls.previousElementSibling as HTMLElement;

      if(this.previewParams) {
        this.preview = createPreview(this.previewParams);
      }

      const debouncedToggleControls = debounce((show: boolean) => {
        this.wrapper.classList.toggle('show-time', show);
      }, 200, false, true);

      this.addEventListener('toggleControls', debouncedToggleControls);

      this.progress = new MediaProgressLine({
        videoTimestamps,
        withTime: true,
        appendToTimeElement: this.preview?.element,
        onScrubTime: windowFeedback && ((time) => windowFeedback('play_filled', toHHMMSS(time | 0))),
        onSeekStart: () => {
          this.wrapper.classList.add('is-seeking');
        },
        onSeekEnd: () => {
          this.wrapper.classList.remove('is-seeking');
          if(IS_TOUCH_SUPPORTED) {
            this.hideControls(true);
          } else if(!this.wrapper.matches(':hover')) {
            this.hideControls(true, 400);
          } else {
            this.showControls();
          }
        },
        onHover: (value) => {
          if(this.previewParams) {
            this.previewSetTime(value * this.video.duration);
            this.previewSetVisible(true);
          }
          this.onTimePreviewToggle?.(true);
        },
        onPointerOut: () => {
          if(this.previewParams) {
            this.previewSetVisible(false);
          }
          this.onTimePreviewToggle?.(false);
        }
      });
      controls.prepend(this.progress.container);
      this.progress.setMedia({
        media: video,
        streamable,
        duration
      });
    }

    if(this.audio) {
      this.lockControls(true);
    }

    if(play/*  && video.paused */) {
      playOrPlayMuted(video).finally(() => { // due to autoplay, play will not call
        this.setIsPlaying(!this.video.paused);
      });
    } else {
      this.setIsPlaying(!this.video.paused);
    }
  }

  public get width() {
    return this.video.videoWidth || this._width;
  }

  public get height() {
    return this.video.videoHeight || this._height;
  }

  private setIsPlaying(isPlaying: boolean) {
    if(this.isPlaying === isPlaying) {
      return;
    }

    this.isPlaying = isPlaying;

    this.toggleActivity(isPlaying);

    if(this.live && !isPlaying) {
      return;
    }

    this.wrapper.classList.toggle('is-playing', isPlaying);
    // An autoplaying stream can fire play before the controls are mounted.
    if(this.windowFeedback && isPlaying) this.wrapper.classList.add('played');
    // * the icon comes after the button is made: its name comes with it
    const icon: Icon = isPlaying ? 'pause_filled' : 'play_filled';
    const label = iconButtonLabel(icon);
    this.toggles.forEach((toggle) => {
      toggle.replaceChildren(Icon(icon));
      toggle.setAttribute('aria-label', label);
      if(this.windowFeedback) toggle.title = label;
    });
  }

  private stylePlayer(initDuration: number, plazaGestures?: PlazaGestures) {
    const {wrapper, video, skin, listenerSetter, live} = this;

    wrapper.classList.add(skin);
    if(live) wrapper.classList.add(`${skin}-live`);

    const html = this.buildControls();
    wrapper.insertAdjacentHTML('beforeend', html);
    // * playback is never mirrored: the controls run left to right in an RTL layout too, the live
    // * stream's included (its viewer count is text in the language's own direction, `dir="auto"`)
    keepLeftToRight(wrapper.querySelector<HTMLElement>(`.${skin}__controls`));
    let timeDuration: HTMLElement;

    const onPlayCallbacks: (() => void)[] = [], onPauseCallbacks: (() => void)[] = [];
    if(skin === 'default') {
      if(this.audio) {
        const stage = document.createElement('div');
        stage.className = 'ckin__audio-stage';
        const disc = document.createElement('div');
        disc.className = 'ckin__audio-disc';
        const label = document.createElement('div');
        label.className = 'ckin__audio-label';
        label.append(Icon('music_filled'));
        disc.append(label);
        stage.append(disc);
        wrapper.firstElementChild.after(stage);
        attachClickEvent(stage, () => {
          this.togglePlay();
        }, {listenerSetter: this.listenerSetter});
      } else if(this.canPause) {
        const mainToggle = this.mainToggle = Button(`${skin}__button--big toggle`, {noRipple: true, icon: 'play_filled'});
        wrapper.firstElementChild.after(mainToggle);
        if(IS_TOUCH_SUPPORTED) {
          attachClickEvent(mainToggle, (e) => {
            cancelEvent(e);
            this.togglePlay();
          }, {listenerSetter: this.listenerSetter});
        }
      }

      const leftControls = wrapper.querySelector('.left-controls') as HTMLElement;
      if(live) {
        this.toggles = [];
      } else {
        const leftToggle = ButtonIcon(` ${skin}__button toggle`, {noRipple: true, ariaLabel: 'Play'});
        leftControls.prepend(leftToggle);
        this.toggles = [leftToggle];
        if(this.audio) {
          const prevButton = ButtonIcon(`fast_rewind_filled ${skin}__button ckin__audio-nav`, {noRipple: true, ariaLabel: 'Downloads.Previous'});
          const nextButton = ButtonIcon(`fast_forward_filled ${skin}__button ckin__audio-nav`, {noRipple: true, ariaLabel: 'Downloads.Next'});
          prevButton.disabled = !this.hasPrev;
          nextButton.disabled = !this.hasNext;
          attachClickEvent(prevButton, () => this.onPrev?.(), {listenerSetter: this.listenerSetter});
          attachClickEvent(nextButton, () => this.onNext?.(), {listenerSetter: this.listenerSetter});
          leftToggle.after(prevButton, nextButton);
        }
      }

      const rightControls = wrapper.querySelector('.right-controls') as HTMLElement;
      if(!live) {
        this.playbackRateButton = createPlaybackRateButton({skin: this.skin, onMenuToggle: this.onMenuToggle});
      }
      let loopButton: HTMLElement;
      if(this.audio) {
        this.video.loop = appMediaPlaybackController.loop;
        loopButton = ButtonIcon(`${this.video.loop ? 'audio_repeat_single' : 'audio_repeat'} ${skin}__button ckin__audio-loop`, {noRipple: true});
        loopButton.classList.toggle('is-active', this.video.loop);
        attachClickEvent(loopButton, () => {
          const nextLoop = !this.video.loop;
          this.video.loop = nextLoop;
          appMediaPlaybackController.loop = nextLoop;
          loopButton.replaceChildren(Icon(nextLoop ? 'audio_repeat_single' : 'audio_repeat'));
          loopButton.classList.toggle('is-active', nextLoop);
        }, {listenerSetter: this.listenerSetter});
      }
      if(!this.audio && !IS_MOBILE && document.pictureInPictureEnabled) {
        this.pipButton = ButtonIcon(`pip ${skin}__button`, {noRipple: true, ariaLabel: 'PictureInPicture'});
      }
      const fullScreenButton = !this.audio ? ButtonIcon(` ${skin}__button`, {noRipple: true}) : undefined;

      rightControls.append(...[
        this.playbackRateButton?.element,
        loopButton,
        !this.audio ? this.createQualityLevelsButton() : undefined,
        this.pipButton,
        fullScreenButton
      ].filter(Boolean));

      const timeElapsed = wrapper.querySelector('.ckin__time-elapsed');
      timeDuration = wrapper.querySelector('.ckin__time-duration') as HTMLElement;

      const volumeSelector = this.volumeSelector = new VolumeSelector({
        listenerSetter,
        vertical: false,
        keepLTR: true,
        media: video,
        useGlobalVolume: this.useGlobalVolume,
        onVolumeChange: this.onVolumeChange
      });

      volumeSelector.btn.classList.remove('btn-icon');
      if(timeElapsed) {
        timeElapsed.parentElement.before(volumeSelector.btn);
      } else {
        leftControls.lastElementChild.before(volumeSelector.btn);
      }

      this.toggles.forEach((button) => {
        attachClickEvent(button, (e) => {
          this.blurPointerTarget(e);
          this.togglePlay();
        }, {listenerSetter: this.listenerSetter});
      });

      if(this.pipButton) {
        attachClickEvent(this.pipButton, (e) => {
          this.blurPointerTarget(e);
          void this.requestPictureInPicture();
        }, {listenerSetter: this.listenerSetter});

        this.debouncePipTime = 20;
        this.debouncedPip = debounce(this._onPip, this.debouncePipTime, false, true);

        this.addPipListeners(video);
      }

      if(this.windowFeedback) this.installWindowControls();
      let pendingClick: number;
      let pendingClickWindow: Window;
      const clearPendingClick = () => {
        if(pendingClick) {
          (pendingClickWindow || window).clearTimeout(pendingClick);
          pendingClick = 0;
          pendingClickWindow = undefined;
        }
      };
      listenerSetter.addCleanup(clearPendingClick);
      if(!IS_TOUCH_SUPPORTED) {
        if(this.canPause && !plazaGestures) {
          attachClickEvent(video, (event) => {
            if(this.checkInteraction() || video.dataset.wasChangingSpeed) {
              return;
            }

            // A double click has its own action, without a pause/play round trip.
            if(this.windowFeedback || this.videoFeed) {
              clearPendingClick();
              if(event.detail < 2) {
                pendingClickWindow = this.ownerWindow;
                pendingClick = pendingClickWindow.setTimeout(() => {
                  pendingClick = 0;
                  pendingClickWindow = undefined;
                  this.togglePlay();
                }, 210);
              }
            } else this.togglePlay();
          }, {listenerSetter: this.listenerSetter});
        }

        const keyDoc = this.wrapper.ownerDocument || getAppWindow().document;
        if(this.listenKeyboardEvents) listenerSetter.add(keyDoc)('keydown', (e: KeyboardEvent) => {
          const isDetachedWindow = keyDoc !== getAppWindow().document;
          if(
            (!isDetachedWindow && overlayCounter.overlaysActive > this.keyboardOverlayDepth) ||
            // * with the a11y layer a key a focused control or an open menu took is theirs, not the player's
            // * and Space on a focused button is a click, which cancelling the key would eat (the big play button
            // * has no click of its own: its Space is the player's; a link opens with Enter, so its Space is too)
            (Modes.a11y && (e.defaultPrevented || contextMenuController.isOpened() || (
              e.code === 'Space' && e.target !== this.mainToggle &&
              (e.target as HTMLElement).closest?.('button, select, textarea, input:not([type="range"])')
            ))) ||
            keyDoc.pictureInPictureElement === video ||
            (this.listenKeyboardEvents === 'fullscreen' && !this.isFullScreen())
          ) { // forward popup is active, etc
            return;
          }

          const {key, code} = e;
          // * F and M are the player's alone: held with Ctrl, Cmd or Alt they are the app's search (Ctrl/Cmd/Alt+F) or
          // * the system's (the window's full screen and minimizing on a Mac), and Option types a character
          const isAlone = !e.ctrlKey && !e.metaKey && !e.altKey;
          if(this.videoFeed && key.startsWith('Arrow')) return;

          if(this.windowFeedback && (e.defaultPrevented || contextMenuController.isOpened() ||
            (e.target as HTMLElement).closest?.('input:not([type="range"]), textarea, select, [contenteditable="true"]') ||
            (key.startsWith('Arrow') && (e.target as HTMLElement).matches?.('input[type="range"]:focus-visible')))) return;
          let good = true;
          if((code === 'KeyF' || (this.windowFeedback && code === 'F11')) && isAlone && !this.audio) {
            this.toggleFullScreen();
          } else if(code === 'KeyM' && isAlone) {
            appMediaPlaybackController.muted = !appMediaPlaybackController.muted;
          } else if(code === 'Space' && this.canPause) {
            this.togglePlay();
          } else if(e.altKey && (code === 'Equal' || code === 'Minus') && this.canSeek) {
            const add = code === 'Equal' ? 1 : -1;
            this.playbackRateButton.controls.changeRateByAmount(add);
          } else if(this.windowFeedback && isAlone && (key === 'ArrowUp' || key === 'ArrowDown')) {
            this.stepVolume(key === 'ArrowUp' ? 1 : -1);
          } else if(this.windowFeedback && isAlone && (key === 'ArrowLeft' || key === 'ArrowRight')) {
            this.seekWindow(key === 'ArrowRight' ? 5 : -5);
          } else if(wrapper.classList.contains('ckin__fullscreen') && isAlone && (key === 'ArrowLeft' || key === 'ArrowRight') && this.canSeek) {
            if(key === 'ArrowLeft') appMediaPlaybackController.seekBackward({action: 'seekbackward'}, this.video);
            else appMediaPlaybackController.seekForward({action: 'seekforward'}, this.video);
          } else {
            good = false;
          }

          if(good) {
            cancelEvent(e);
            return false;
          }
        });
      }

      const plaza = plazaGestures && installPlazaGestures(video, plazaGestures, () => {
        if(!this.checkInteraction()) this.togglePlay();
      });
      if(plaza) listenerSetter.addCleanup(plaza.dispose);
      if(this.canPause && !this.audio && !plaza) {
        this.speedDragHandler = createSpeedDragHandler({
          video: this.video,
          onShowSpeed: () => {
            this.hideControls();
          },
          onHideSpeed: () => {
            this.showControls();
          }
        });
        this.wrapper.append(this.speedDragHandler.element);
      }
      if(this.canPause && !this.audio) {
        listenerSetter.add(video)('contextmenu', (e) => {
          e.preventDefault();
        });
      }

      if(IS_TOUCH_SUPPORTED && !this.audio && this.canSeek && !plaza) {
        this.installTouchDoubleTapSeek();
      }

      if(fullScreenButton) {
        listenerSetter.add(video)('dblclick', () => {
          if(!IS_TOUCH_SUPPORTED && !plaza) {
            clearPendingClick();
            if(this.videoFeed) this.videoFeed.bookmark();
            else this.toggleFullScreen();
          }
        });

        attachClickEvent(fullScreenButton, (e) => {
          this.blurPointerTarget(e);
          this.toggleFullScreen();
        }, {listenerSetter: this.listenerSetter});

        const fsDoc = wrapper.ownerDocument || document;
        addFullScreenListener(fsDoc, () => this._onFullScreen(fullScreenButton), listenerSetter);
        this._onFullScreen(fullScreenButton, true);
      }

      if(timeElapsed) {
        listenerSetter.add(video)('timeupdate', () => {
          if(!video.paused && !this.isPlaying) {
            console.warn('video: fixing missing play event');
            simulateEvent(video, 'play');
          }

          timeElapsed.textContent = toHHMMSS(video.currentTime | 0);
        });
      }

      const onPlay = () => {
        wrapper.classList.add('played');

        if(!live && !this.audio) {
          onPlayCallbacks.push(() => {
            this.hideControls(true);
          });
        }

        indexOfAndSplice(onPlayCallbacks, onPlay);
      };

      if(this.hadContainer) {
        onPlay();
      }

      onPlayCallbacks.push(onPlay);
      // A preloaded slide can already be playing when its controls mount.
      if(plaza && !video.paused) onPlay();
      onPauseCallbacks.push(() => {
        this.showControls(false);
      });

      listenerSetter.add(appMediaPlaybackController)('playbackParams', () => {
        if(plaza?.holding()) return;
        if(this.video.playbackRate !== appMediaPlaybackController.playbackRate) {
          this.video.playbackRate = appMediaPlaybackController.playbackRate;
        }
        if(this.video.dataset.startedChangingSpeed) return;
        this.playbackRateButton.controls.setPlayBackRate(appMediaPlaybackController.playbackRate);
      });

      if(live) {
        this.liveEl = i18n('Rtmp.MediaViewer.Live');
        this.liveEl.classList.add('controls-live');
        leftControls.prepend(this.liveEl);
      }
    }

    listenerSetter.add(video)('play', () => {
      this.setIsPlaying(true);
      onPlayCallbacks.forEach((cb) => cb());
    });

    listenerSetter.add(video)('pause', () => {
      this.setIsPlaying(false);
      onPauseCallbacks.forEach((cb) => cb());
    });

    if(timeDuration) {
      // * the message's duration stands in while the video's is unknown (a stream's is Infinity till its metadata)
      const updateDuration = () => {
        const duration = getKnownDuration(video.duration, initDuration);
        if(duration) timeDuration.textContent = toHHMMSS(Math.round(duration));
      };
      updateDuration();
      listenerSetter.add(video)('durationchange', updateDuration);
      listenerSetter.add(video)('loadedmetadata', updateDuration);
      if(!getKnownDuration(video.duration, initDuration)) {
        onMediaLoad(video).then(updateDuration, () => {});
      }
    }
  }

  private createQualityLevelsButton() {
    this.qualityLevelsButton = createQualityLevelsSwitchButton({skin: this.skin, video: this.video, onMenuToggle: this.onMenuToggle});

    return this.qualityLevelsButton.element;
  }

  public async loadQualityLevels() {
    this.qualityLevelsButton?.controls.loadQualityLevels();
  }

  protected checkInteraction() {
    if(this.shouldEnableSoundOnClick?.()) {
      this.volumeSelector.setVolume({volume: 1, muted: false});
      return true;
    }

    return false;
  }

  protected _onPip = (pip: boolean) => {
    this._inPip = pip;
    this.wrapper.style.visibility = pip ? 'hidden': '';
    this.onPip?.(pip);
  };

  protected onEnterPictureInPictureLeave = (e: Event) => {
    const onPause = () => {
      clearTimeout(timeout);
      this.onPipClose?.();
    };
    const listener = this.listenerSetter.add(e.target)('pause', onPause, {once: true}) as any as Listener;
    const timeout = setTimeout(() => {
      this.listenerSetter.remove(listener);
    }, this.debouncePipTime);
  };

  protected onEnterPictureInPicture = (e: Event) => {
    this.debouncedPip(true);
    this.listenerSetter.add(e.target)('leavepictureinpicture', this.onEnterPictureInPictureLeave, {once: true});
  };

  protected onLeavePictureInPicture = () => {
    this.debouncedPip(false);
  };

  protected addPipListeners(video: HTMLVideoElement) {
    this.listenerSetter.add(video)('enterpictureinpicture', this.onEnterPictureInPicture);
    this.listenerSetter.add(video)('leavepictureinpicture', this.onLeavePictureInPicture);
  }

  public requestPictureInPicture = async() => {
    if(this.video.duration) {
      if(this.isFullScreen()) {
        this.onFullScreenToPip?.();
      }

      void this.video.requestPictureInPicture().catch(() => {
        this.windowFeedback?.('warning_filled', I18n.format('Drive.PreviewError', true), 2000);
      });
      this.checkInteraction();
      return;
    }

    if(!this.emptyPipVideo) {
      const {width, height} = this;
      this.emptyPipVideo = document.createElement('video');
      this.emptyPipVideo.autoplay = true;
      this.emptyPipVideo.muted = true;
      this.emptyPipVideo.playsInline = true;
      this.emptyPipVideo.style.position = 'absolute';
      this.emptyPipVideo.style.visibility = 'hidden';
      (this.wrapper.ownerDocument?.body || getOverlayRoot()).prepend(this.emptyPipVideo);
      this.emptyPipVideo.srcObject = createCanvasStream({width, height, image: this.emptyPipVideoSource});
      this.addPipListeners(this.emptyPipVideo);
    }

    const emptyPipVideo = this.emptyPipVideo;
    const loaded = await onMediaLoad(emptyPipVideo).then(() => true, () => false);
    // * the player went while its stand-in was loading (and the stand-in with it), or it did not load
    if(!loaded || this.emptyPipVideo !== emptyPipVideo) return;
    emptyPipVideo.requestPictureInPicture();

    onMediaLoad(this.video).then(() => {
      const pipDoc = this.wrapper.ownerDocument || getAppWindow().document;
      if(pipDoc.pictureInPictureElement === this.emptyPipVideo) {
        pipDoc.exitPictureInPicture();
        this.video.requestPictureInPicture();
      }
    });
  };

  private stepVolume(direction: number) {
    const current = this.video.muted ? 0 : this.video.volume;
    const volume = Math.max(0, Math.min(1, Math.round(current * 20 + direction) / 20));
    appMediaPlaybackController.volume = volume;
    appMediaPlaybackController.muted = volume === 0;
  }

  private seekWindow(seconds: number) {
    const video = this.video;
    if(!Number.isFinite(video.duration)) return;
    const time = Math.max(0, Math.min(video.duration, video.currentTime + seconds));
    setCurrentTime(video, time);
    this.windowFeedback(seconds > 0 ? 'fast_forward_filled' : 'fast_rewind_filled', toHHMMSS(time | 0));
    this.showControls();
  }

  private installWindowControls() {
    const {video, listenerSetter, wrapper, windowFeedback} = this;
    const volumeIcon = this.volumeSelector.btn;
    const updateMuteTitle = () => {
      volumeIcon.title = I18n.format(video.muted ? 'VoipUnmute' : 'Call.Mute', true);
    };
    updateMuteTitle();
    listenerSetter.add(video)('volumechange', () => {
      const percent = video.muted ? 0 : Math.round(video.volume * 100);
      updateMuteTitle();
      windowFeedback(percent ? 'volume_up_filled' : 'volume_off_filled', percent + '%');
    });
    listenerSetter.add(video)('ratechange', () => {
      if(!video.dataset.startedChangingSpeed) windowFeedback('premium_speed_filled', video.playbackRate + '×');
    });
    let lastWheel = -Infinity;
    listenerSetter.add(wrapper)('wheel', (e: WheelEvent) => {
      if(e.ctrlKey || e.metaKey || !e.deltaY || (e.target as HTMLElement).closest('.btn-menu')) return;
      e.preventDefault();
      if(e.timeStamp - lastWheel < 45) return;
      lastWheel = e.timeStamp;
      this.stepVolume(e.deltaY < 0 ? 1 : -1);
      this.showControls();
    }, {passive: false});
    if(this.playbackRateButton) {
      const rate = this.playbackRateButton.element.querySelector<HTMLElement>('.btn-menu-toggle');
      const updateRate = () => {
        rate.dataset.speed = video.playbackRate + '×';
        rate.title = I18n.format('AccDescr.PlaybackSpeed', true);
        rate.setAttribute('aria-label', rate.title + ' ' + rate.dataset.speed);
      };
      updateRate();
      listenerSetter.add(video)('ratechange', updateRate);
    }
    if(this.pipButton) this.pipButton.title = I18n.format('PictureInPicture', true);
    const toggle = this.toggles[0];
    const rewind = ButtonIcon('fast_rewind_filled default__button', {noRipple: true, ariaLabel: 'DocumentViewer.Rewind'});
    const forward = ButtonIcon('fast_forward_filled default__button', {noRipple: true, ariaLabel: 'DocumentViewer.Forward'});
    rewind.title = I18n.format('DocumentViewer.Rewind', true);
    forward.title = I18n.format('DocumentViewer.Forward', true);
    attachClickEvent(rewind, (e) => {
      this.blurPointerTarget(e);
      this.seekWindow(-5);
    }, {listenerSetter});
    attachClickEvent(forward, (e) => {
      this.blurPointerTarget(e);
      this.seekWindow(5);
    }, {listenerSetter});
    toggle.before(rewind);
    toggle.after(forward);
    const updateSeekButtons = () => {
      const unknown = !Number.isFinite(video.duration);
      rewind.disabled = unknown || video.currentTime <= 0;
      forward.disabled = unknown || video.currentTime >= video.duration;
    };
    listenerSetter.add(video)('timeupdate', updateSeekButtons);
    listenerSetter.add(video)('durationchange', updateSeekButtons);
    updateSeekButtons();
  }

  protected togglePlay(isPaused = this.video.paused) {
    if(!this.windowFeedback) {
      this.video[isPaused ? 'play' : 'pause']();
      return;
    }
    if(isPaused) {
      void this.video.play().then(() => {
        if(!this.video.paused) this.windowFeedback?.('play_filled', '', 520);
      }).catch((error) => {
        if(error.name !== 'AbortError') this.windowFeedback?.('warning_filled', I18n.format('Drive.PreviewError', true), 2000);
      });
    } else {
      this.video.pause();
      this.windowFeedback?.('pause_filled', '', 520);
    }
  }

  private buildControls() {
    const skin = this.skin;

    if(skin === 'default') {
      const time = this.live ? `
      <span class="left-controls-watching" dir="auto"></span>
      ` : `
      <time class="ckin__time-elapsed">0:00</time>
      <span> / </span>
      <time class="ckin__time-duration">0:00</time>
      `

      return `
      <div class="${skin}__gradient-bottom ckin__controls"></div>
      <div class="${skin}__controls ckin__controls">
        <div class="bottom-controls night">
          <div class="left-controls">
            <div class="ckin__time">
              ${time}
            </div>
          </div>
          <div class="right-controls"></div>
        </div>
      </div>`;
    }
  }

  protected blurPointerTarget(e?: MouseEvent) {
    if(e && e.detail > 0) {
      const target = (e.currentTarget || e.target) as HTMLElement;
      target?.blur?.();
    }
  }

  public cancelFullScreen() {
    const doc = this.wrapper.ownerDocument || document;
    const fsEl = getFullScreenElement(doc);
    if(fsEl && (fsEl === this.wrapper || fsEl === this.fullScreenElement || fsEl === this.videoFeed?.host)) {
      this.toggleFullScreen();
    }
  }

  protected toggleFullScreen() {
    const player = this.wrapper;
    const target = this.videoFeed?.host || this.fullScreenElement || player;
    const doc = target.ownerDocument || player.ownerDocument || document;

    // * https://caniuse.com/#feat=fullscreen
    if(IS_APPLE_MOBILE) {
      const video = this.video as any;
      video.webkitEnterFullscreen();
      video.enterFullscreen();
      return;
    }

    if(!isFullScreen(doc)) {
      // Fullscreen genuinely can't be entered while the client is popped into a Document PiP window:
      // the Fullscreen API is disabled there by spec, AND Chrome won't carry the click's user-activation
      // from the PiP window over to the tab — so there's no single gesture that can fullscreen the tab's
      // video either. Rather than silently fail (or close PiP with nothing to show for it), tell the user
      // to return to the tab first. Outside PiP this branch is a no-op.
      if(isClientPipOpen() && doc === getAppWindow().document) {
        toastNew({langPackKey: 'ClientPip.FullscreenHint'});
        return;
      }

      requestFullScreen(target);
      this.checkInteraction();
    } else {
      cancelFullScreen(doc);
    }
  }

  private installTouchDoubleTapSeek() {
    const {video, wrapper, listenerSetter} = this;
    const SEEK_STEP = 10;
    const DOUBLE_TAP_WINDOW = 320;
    let startX = 0;
    let startY = 0;
    let moved = false;
    let lastTapAt = 0;
    let feedTapTimer: number;
    const clearFeedTap = () => {
      this.ownerWindow.clearTimeout(feedTapTimer);
      feedTapTimer = undefined;
    };
    listenerSetter.addCleanup(clearFeedTap);
    let lastSide: 'left' | 'right' | null = null;
    let accumulated = 0;
    let feedbackEl: HTMLDivElement;
    let feedbackTimer: number;

    const clearFeedback = () => {
      if(feedbackTimer) {
        window.clearTimeout(feedbackTimer);
        feedbackTimer = 0;
      }
      feedbackEl?.remove();
      feedbackEl = undefined;
      accumulated = 0;
    };
    listenerSetter.addCleanup(clearFeedback);

    const showFeedback = (side: 'left' | 'right', delta: number) => {
      if(!feedbackEl) {
        feedbackEl = document.createElement('div');
        feedbackEl.className = 'ckin__seek-feedback';
        wrapper.append(feedbackEl);
      }
      feedbackEl.dataset.side = side;
      feedbackEl.textContent = (delta > 0 ? '+' : '') + delta + 's';
      feedbackEl.classList.add('is-visible');
      if(feedbackTimer) window.clearTimeout(feedbackTimer);
      feedbackTimer = window.setTimeout(() => {
        feedbackTimer = 0;
        feedbackEl?.classList.remove('is-visible');
        accumulated = 0;
      }, 650);
    };

    listenerSetter.add(video)('touchstart', (e: TouchEvent) => {
      if(e.touches.length !== 1) {
        moved = true;
        return;
      }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      moved = false;
    }, {passive: true});

    listenerSetter.add(video)('touchmove', (e: TouchEvent) => {
      if(moved || e.touches.length !== 1) return;
      if(Math.hypot(e.touches[0].clientX - startX, e.touches[0].clientY - startY) > 16) {
        moved = true;
      }
    }, {passive: true});

    listenerSetter.add(video)('touchend', (e: TouchEvent) => {
      if(moved || e.changedTouches.length !== 1 || video.dataset.wasChangingSpeed) return;
      if(this.videoFeed) {
        const feed = this.videoFeed;
        cancelEvent(e);
        if(feedTapTimer) {
          clearFeedTap();
          feed.bookmark();
        } else {
          feedTapTimer = this.ownerWindow.setTimeout(() => {
            feedTapTimer = undefined;
            if(this.videoFeed === feed && !this.checkInteraction()) this.togglePlay();
          }, DOUBLE_TAP_WINDOW);
        }
        return;
      }
      if(!Number.isFinite(video.duration) || video.duration <= 0) return;
      const rect = video.getBoundingClientRect();
      if(!rect.width) return;
      const ratio = (e.changedTouches[0].clientX - rect.left) / rect.width;
      const side: 'left' | 'right' | null = ratio < 0.33 ? 'left' : ratio > 0.67 ? 'right' : null;
      const now = performance.now();
      if(side && side === lastSide && now - lastTapAt <= DOUBLE_TAP_WINDOW) {
        lastTapAt = now;
        const step = side === 'right' ? SEEK_STEP : -SEEK_STEP;
        const next = Math.max(0, Math.min(video.duration, video.currentTime + step));
        setCurrentTime(video, next);
        accumulated = (Math.sign(accumulated) === Math.sign(step) ? accumulated : 0) + step;
        showFeedback(side, accumulated);
        cancelEvent(e);
        return;
      }
      lastSide = side;
      lastTapAt = side ? now : 0;
    });
  }

  private toggleActivity(active: boolean) {
    apiManagerProxy.invokeVoid('toggleUninteruptableActivity', {
      activity: 'UsingVideoPlayer',
      active
    });
    const nativeViewer = (window as Window & {
      desktopMediaViewer?: {setKeepScreenOn?: (keep: boolean) => void}
    }).desktopMediaViewer;
    nativeViewer?.setKeepScreenOn?.(active);
  }

  public isFullScreen() {
    return isFullScreen(this.wrapper.ownerDocument || document);
  }

  protected _onFullScreen(fullScreenButton: HTMLElement, noEvent?: boolean) {
    const isFull = this.isFullScreen();
    this.wrapper.classList.toggle('ckin__fullscreen', isFull);
    if(!isFull) {
      fullScreenButton.replaceChildren(Icon('fullscreen'));
      fullScreenButton.title = I18n.format('Call.Fullscreen.Enter', true);
    } else {
      fullScreenButton.replaceChildren(Icon('smallscreen'));
      fullScreenButton.title = I18n.format('Call.Fullscreen.Exit', true);
    }

    fullScreenButton.setAttribute('aria-label', fullScreenButton.title);
    if(!noEvent) {
      const nativeViewer = (window as Window & {
        desktopMediaViewer?: {setFullscreenOrientation?: (mode: string) => void}
      }).desktopMediaViewer;
      nativeViewer?.setFullscreenOrientation?.(isFull ? (this.width > this.height ? 'landscape' : 'portrait') : 'auto');
      this.showControls();
      this.onFullScreen?.(isFull);
    }
  }

  public dimBackground() {
    this.wrapper.classList.add('dim-background');
  }

  public setTimestamp(timestamp: number) {
    setCurrentTime(this.video, timestamp);
    this.togglePlay(true);
  }

  public cleanup() {
    super.cleanup();
    this.listenerSetter.removeAll();
    this.progress?.removeListeners();
    this.volumeSelector?.removeListeners();
    this.qualityLevelsButton?.dispose();
    this.playbackRateButton?.dispose();
    this.speedDragHandler?.dispose();
    this.preview?.dispose();
    this.onMenuToggle =
      this.onTimePreviewToggle =
      this.onPip =
      this.onVolumeChange =
      this.onFullScreen =
      this.onFullScreenToPip =
      this.shouldEnableSoundOnClick =
      undefined;

    this.progress?.cleanup();

    // * the picture-in-picture stand-in (made before the video loaded) goes with the player, with its canvas stream
    if(this.emptyPipVideo) {
      stopStreamTracks(this.emptyPipVideo.srcObject as MediaStream);
      clearMediaElementSource(this.emptyPipVideo);
      this.emptyPipVideo.remove();
      this.emptyPipVideo = undefined;
    }

    this.toggleActivity(false);
  }

  public unmount() {
    [this.mainToggle, this.gradient, this.controls].forEach((element) => {
      element.remove();
    });
  }

  public setupLiveMenu(buttons: ButtonMenuItemOptionsVerifiable[]) {
    this.liveMenuButton = ButtonMenuToggle({
      direction: 'top-left',
      buttons: buttons,
      buttonOptions: {
        noRipple: true
      }
    });
    this.wrapper.querySelector('.right-controls').prepend(this.liveMenuButton);
  }

  public updateLiveViewersCount(count: number) {
    this.wrapper.querySelector('.left-controls-watching').replaceChildren(i18n('Rtmp.Watching', [numberThousandSplitterForWatching(Math.max(1, count))]));
  }

  get inPip() {
    return this._inPip;
  }
}
