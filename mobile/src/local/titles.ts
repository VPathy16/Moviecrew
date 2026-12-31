import { Anton_400Regular } from '@expo-google-fonts/anton';
import { Archivo_700Bold } from '@expo-google-fonts/archivo';
import { Catamaran_900Black } from '@expo-google-fonts/catamaran';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';

import { titleDetail, titleLook, titleWidth, type Title } from '@/lib/layers';
import { pitchOf, scriptOf } from '@/lib/lettering';

import { drawTitle } from '../../modules/film-video';

/**
 * Titles as pictures. The phone draws each one once, and the preview and
 * the saved film both show that picture, so they can't differ. The browser
 * build uses titles.web.ts.
 */

/** Sizes are in units of a frame TITLE_FRAME on its shorter side. */
export type TitlePicture = { uri: string; width: number; height: number };

const drawn = new Map<string, Promise<TitlePicture>>();

const FACES = { latin: Anton_400Regular, tamil: Catamaran_900Black, plain: Archivo_700Bold };

/** Where a typeface's file is. The phone's own faces serve the scripts we don't ship one for. */
async function faceFor(text: string, face: 'poster' | 'plain') {
  const script = scriptOf(text);
  if (script === 'other') return null;
  const [asset] = await Asset.loadAsync(script === 'tamil' ? FACES.tamil : face === 'poster' ? FACES.latin : FACES.plain);
  return asset?.localUri ?? null;
}

async function draw(title: Title, aspectRatio: string): Promise<TitlePicture> {
  const look = titleLook(title);
  const text = title.text.trim();
  return drawTitle({
    text: look.face === 'poster' ? text.toLocaleUpperCase() : text,
    font: await faceFor(text, look.face),
    size: look.size,
    pitch: pitchOf(text) * 1.08,
    ink: look.ink,
    ground: look.ground,
    shadow: look.shadow,
    maxWidth: titleWidth(aspectRatio),
    detail: titleDetail(title.scale),
  });
}

export function titlePicture(title: Title, aspectRatio: string): Promise<TitlePicture> {
  const key = titleKey(title, aspectRatio);
  const before = drawn.get(key);
  const picture = (before ?? Promise.reject(new Error('Not drawn yet.')))
    // The phone may have cleared the picture away to free up space.
    .then((p) => (new File(p.uri).exists ? p : Promise.reject(new Error('Cleared.'))))
    .catch(() => draw(title, aspectRatio));
  drawn.set(key, picture);
  return picture;
}

/** What a title's picture depends on. Where it is and when it shows change nothing. */
export const titleKey = (t: Title, aspectRatio: string) => [t.text, t.style, t.ink, titleDetail(t.scale), aspectRatio].join('|');
