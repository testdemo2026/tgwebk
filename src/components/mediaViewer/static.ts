import I18n from '@lib/langPack';
import EmptyListLoader from '@helpers/emptyListLoader';
import mediaSizes from '@helpers/mediaSizes';
import {Photo, Document} from '@layer';
import AppMediaViewerBase, {type ExternalMedia} from '@components/mediaViewer/base';
import {ButtonMenuItemOptionsVerifiable} from '@components/buttonMenu';
import AppSharedMediaTab from '@components/sidebarRight/tabs/sharedMediaTab';
import appDownloadManager from '@lib/appDownloadManager';
import {wrapAsyncClickHandler} from '@helpers/wrapAsyncClickHandler';
import {attachClickEvent} from '@helpers/dom/clickEvent';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';


export type AppMediaViewerStaticTargetType = {
  media: Photo.photo | Document.document;
  element: HTMLElement;
  fromId: PeerId
  timestamp: number;
  peerId: PeerId;
  mid?: number;
};

type OpenMediaArgs = AppMediaViewerStaticTargetType & {
  allTargets?: AppMediaViewerStaticTargetType[];
  index?: number;
  fromRight: number;
};

export default class AppMediaViewerStatic extends AppMediaViewerBase<never, 'forward', AppMediaViewerStaticTargetType> {
  constructor() {
    super(new EmptyListLoader, ['forward']);

    const buttons: ButtonMenuItemOptionsVerifiable[] = [
      {
        icon: 'forward',
        text: 'Forward',
        onClick: this.onForwardClick
      }, {
        icon: 'download',
        text: 'MediaViewer.Context.Download',
        onClick: this.onDownloadClick
      }
    ];

    this.setBtnMenuToggle(buttons);

    this.setListeners();
  }

  protected setListeners(): void {
    super.setListeners();
    attachClickEvent(this.buttons.forward, this.onForwardClick);
  }

  onPrevClick = (target: AppMediaViewerStaticTargetType) => {
    this.openMedia({
      ...target,
      fromRight: -1
    });
  };

  onNextClick = (target: AppMediaViewerStaticTargetType) => {
    this.openMedia({
      ...target,
      fromRight: 1
    });
  };

  onForwardClick = () => {
    const target = this.target;
    if(target.mid) {
      hotReloadGuard.showForwardPopup({
        [target.peerId]: [target.mid]
      }, undefined, undefined, () => {
        return this.close();
      });
    }
  };

  onAuthorClick = async(e: MouseEvent) => {
    await this.close(e)
    if(mediaSizes.isMobile) {
      const tab = hotReloadGuard.appSidebarRight.getTab(AppSharedMediaTab);
      if(tab) {
        tab.close();
      }
    }

    hotReloadGuard.appImManager.setInnerPeer({
      peerId: this.target.peerId
    });
  };

  onDownloadClick = wrapAsyncClickHandler(async() => {
    await appDownloadManager.downloadToDisc({media: this.target.media, queueId: hotReloadGuard.appImManager.chat.bubbles.lazyLoadQueue.queueId});
  });

  public openMedia({allTargets, index, ...rest}: OpenMediaArgs) {
    const prevTargets = index !== undefined && allTargets ? allTargets.slice(0, index) : undefined;
    const nextTargets = index !== undefined && allTargets ? allTargets.slice(index + 1) : undefined;
    console.log('my-debug rest', rest)
    if(this.isAskedTooLate()) return;

    this._openMedia({
      prevTargets,
      nextTargets,
      target: rest.element,
      ...rest
    });
    Object.assign(this.target, {
      media: rest.media,
      element: rest.element,
      fromId: rest.fromId,
      timestamp: rest.timestamp,
      peerId: rest.peerId,
      mid: rest.mid
    });
  }
}

type ExternalTarget = {element: HTMLElement, source: ExternalMedia};

export class AppMediaViewerExternal extends AppMediaViewerBase<never, never, ExternalTarget> {
  constructor() {
    super(new EmptyListLoader, []);
    this.setBtnMenuToggle([{icon: 'download', text: 'MediaViewer.Context.Download', onClick: this.onDownloadClick}]);
    this.setListeners();
  }

  onDownloadClick = async() => {
    const button = this.buttons.download;
    if(button.hasAttribute('disabled')) return;
    const slide = this.tempId;
    button.toggleAttribute('disabled', true);
    button.setAttribute('aria-busy', 'true');
    this.showWindowFeedback('download', I18n.format('Loading', true));
    try {
      const submitted = await this.target.source.download();
      if(slide !== this.tempId) return;
      if(submitted === false) throw new Error('Download failed');
      this.showWindowFeedback('check', I18n.format('DocumentViewer.DownloadRequested', true), 1500);
    } catch{
      if(slide === this.tempId) this.showWindowFeedback('warning_filled', I18n.format('Downloads.Failed', true), 2500);
    } finally {
      button.removeAttribute('disabled');
      button.removeAttribute('aria-busy');
    }
  };
  onPrevClick = (target: ExternalTarget) => this.showSource(target, -1);
  onNextClick = (target: ExternalTarget) => this.showSource(target, 1);

  open(sources: ExternalMedia[], index: number) {
    if(this.isAskedTooLate()) return;
    const targets = sources.map((source) => ({source, element: this.content.media}));
    this.showSource(targets[index], 0, targets.slice(0, index), targets.slice(index + 1));
  }

  private showSource(target: ExternalTarget, fromRight: number, prevTargets?: ExternalTarget[], nextTargets?: ExternalTarget[]) {
    this.author.nameEl.textContent = target.source.name;
    void this._openMedia({
      external: target.source, noAuthor: true, fromId: '', timestamp: 0, fromRight, prevTargets, nextTargets
    });
    this.target = target;
  }
}
