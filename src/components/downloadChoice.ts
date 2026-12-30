import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import {readPreferences, requestAccess, type DownloadPreferences} from '@lib/files/downloadPreferences';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import makeError from '@helpers/makeError';

export async function chooseDownload(user: PeerId, session: ReturnType<typeof getAccountSession>) {
  // A storage failure must not make the normal download inaccessible.
  const prefs = await readPreferences(user).catch((): DownloadPreferences => undefined);
  if(isSessionLeaving(session)) throw makeError('DOWNLOAD_CANCELED');

  return new Promise<DownloadPreferences>((resolve, reject) => {
    hotReloadGuard.showPeerPopup('popup-confirmation', {
      titleLangKey: 'Downloads.Choose',
      buttons: [
        {langKey: 'Downloads.Normal', callback: () => resolve(undefined)},
        {
          langKey: 'Downloads.Fast',
          callback: async() => {
            try {
              if(!prefs) {
                showDownloadError();
                return false;
              }
              await requestAccess(prefs);
              resolve(prefs);
            } catch{
              hotReloadGuard.toastNew({langPackKey: 'Downloads.Permission'});
              return false;
            }
          }
        },
        {langKey: 'Cancel', isCancel: true}
      ],
      onCloseAfterTimeout: () => reject(makeError('DOWNLOAD_CANCELED'))
    });
  });
}

export function showResumeStatus(available: boolean) {
  hotReloadGuard.toastNew({langPackKey: available ? 'Downloads.Resuming' : 'Downloads.ResumeUnavailable'});
}

export function showSkipped(name: string) {
  hotReloadGuard.toastNew({langPackKey: 'Downloads.Skipped', langPackArguments: [name]});
}

export function showSaved(folder: string) {
  hotReloadGuard.toastNew({langPackKey: 'Downloads.Saved', langPackArguments: [folder]});
}

export function showDownloadError() {
  hotReloadGuard.toastNew({langPackKey: 'Downloads.Error'});
}
