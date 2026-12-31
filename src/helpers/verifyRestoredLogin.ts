import App from '@config/app';
import pause from '@helpers/schedulers/pause';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import type {TabManagers} from '@lib/managers';
import {ConnectionStatus} from '@lib/mtproto/connectionStatus';

export default async function verifyRestoredLogin(tab: TabManagers, active: () => boolean) {
  const managers = bindManagersToSession(tab);
  await managers.apiUpdatesManager.whenInitialSynced();
  const dcId = await managers.apiManager.getBaseDcId() || App.baseDcId;
  let consecutive = 0;
  for(let attempt = 0; attempt < 60; ++attempt) {
    await pause(1000);
    const connections = await managers.rootScope.getConnectionStatus();
    if(!active()) return false;
    const ready = connections['NET-' + dcId]?.status === ConnectionStatus.Connected &&
      !document.body.classList.contains('has-auth-pages') &&
      Array.from(document.querySelectorAll('#page-chats #chatlist-container .chatlist-chat'))
      .some(row => row.getClientRects().length);
    consecutive = ready ? consecutive + 1 : 0;
    if(consecutive >= 3) return true;
  }
  return false;
}
