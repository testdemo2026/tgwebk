import Modes from '@config/modes';

export function downloadModeKey(user: PeerId) {
  return 'parallelDownload' + (Modes.test ? '_test_' : '_') + user;
}

export function offerParallelDownload(user: PeerId) {
  try {
    return localStorage.getItem(downloadModeKey(user)) === '1';
  } catch{
    return false;
  }
}

export async function preferUploadMedia(user: PeerId) {
  try {
    const {readPreferences} = await import('@lib/files/downloadPreferences');
    return (await readPreferences(user)).uploadMedia;
  } catch{
    return true;
  }
}
