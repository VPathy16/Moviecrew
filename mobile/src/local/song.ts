import * as Crypto from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';

import { commit } from './films';
import { importMedia, probeDuration, removeMedia } from './media';

/** Endings both phones can play. Others are tried as MP3, which most turn out to be. */
const KNOWN = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'caf', 'aif', 'aiff', 'ogg', 'opus'];

/** Puts a song from the phone's files under the film, in place of any there. False when the person backs out. */
export async function bringSong(film: string) {
  const picked = await getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
  const file = picked.assets?.[0];
  if (!file) return false;
  const ending = file.name.split('.').pop()?.toLowerCase() ?? '';
  const media_id = `song-${Crypto.randomUUID()}.${KNOWN.includes(ending) ? ending : 'mp3'}`;
  try {
    const seconds = await probeDuration(await importMedia(media_id, file.uri));
    if (!seconds) throw new Error('This song couldn’t be read. Try an MP3 or M4A.');
    const name = file.name.replace(/\.[^.]+$/, '');
    await commit(film, null, [{ op: 'set_music', music: { media_id, name, seconds, start: 0, volume: 0.6, fade: true } }], 'Add music', { [media_id]: { frames: 0, duration_s: seconds } });
    return true;
  } catch (e) {
    removeMedia(media_id);
    throw e;
  }
}
