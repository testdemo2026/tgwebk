import rootScope from '@lib/rootScope';
import showPeerPopup from '@components/popups/peer';
import {isChineseDocumentLang} from '@/langZh/detect';

export default function showSendNowPopup(peerId: PeerId, mids: number[], onConfirm?: () => void) {
  const isZh = isChineseDocumentLang();
  showPeerPopup('popup-delete-chat', {
    title: isZh ? '立即发送消息' : `Send Message${mids.length > 1 ? 's' : ''} Now`,
    description: isZh ?
      (mids.length > 1 ? `立即发送这 ${mids.length} 条消息？` : '立即发送这条消息？') :
      (mids.length > 1 ? 'Send ' + mids.length + ' messages now?' : 'Send message now?'),
    buttons: [{
      langKey: 'Send',
      callback: () => {
        onConfirm && onConfirm();
        rootScope.managers.appMessagesManager.sendScheduledMessages(peerId, mids);
      }
    }]
  });
}
