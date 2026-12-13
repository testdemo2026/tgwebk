import type {MyMessage} from '@appManagers/appMessagesManager';
import getMediaFromMessage from '@appManagers/utils/messages/getMediaFromMessage';
import getServerMessageId from '@appManagers/utils/messageId/getServerMessageId';

export default function getMessageDownloadOptions(message: MyMessage) {
  const {peerId, mid, date} = message;
  return {
    media: getMediaFromMessage(message, true),
    source: {peerId, mid},
    messageDate: date,
    messagePrefix: peerId + '_' + getServerMessageId(mid) + '_'
  };
}
