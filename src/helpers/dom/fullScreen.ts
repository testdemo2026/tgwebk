import type ListenerSetter from '@helpers/listenerSetter';
import noop from '@helpers/noop';

export function requestFullScreen(element: HTMLElement) {
  if(element.requestFullscreen) {
    Promise.resolve(element.requestFullscreen()).catch(noop);
    // @ts-ignore
  } else if(element.mozRequestFullScreen) {
    // @ts-ignore
    element.mozRequestFullScreen(); // Firefox
    // @ts-ignore
  } else if(element.webkitRequestFullscreen) {
    // @ts-ignore
    element.webkitRequestFullscreen(); // Chrome and Safari
    // @ts-ignore
  } else if(element.msRequestFullscreen) {
    // @ts-ignore
    element.msRequestFullscreen();
  }
}

export function cancelFullScreen(doc: Document = document) {
  if(doc.exitFullscreen) {
    doc.exitFullscreen().catch(noop);
    // @ts-ignore
  } else if(doc.cancelFullScreen) {
    // @ts-ignore
    doc.cancelFullScreen();
    // @ts-ignore
  } else if(doc.mozCancelFullScreen) {
    // @ts-ignore
    doc.mozCancelFullScreen();
    // @ts-ignore
  } else if(doc.webkitCancelFullScreen) {
    // @ts-ignore
    doc.webkitCancelFullScreen();
    // @ts-ignore
  } else if(doc.msExitFullscreen) {
    // @ts-ignore
    doc.msExitFullscreen();
  }
}

export function addFullScreenListener(element: HTMLElement | Document, callback: (e: Event) => any, listenerSetter?: ListenerSetter) {
  const addListener = listenerSetter ? listenerSetter.add(element) : element.addEventListener.bind(element);
  'webkitfullscreenchange mozfullscreenchange fullscreenchange MSFullscreenChange'.split(' ').forEach((eventName) => {
    addListener(eventName, callback, false);
  });
}

export function getFullScreenElement(doc: Document = document): HTMLElement {
  // @ts-ignore
  return doc.fullscreenElement || doc.mozFullScreenElement || doc.webkitFullscreenElement || doc.msFullscreenElement;
}

export function isFullScreen(doc: Document = document) {
  return !!getFullScreenElement(doc);
}
