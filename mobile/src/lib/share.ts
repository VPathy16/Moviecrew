import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Linking, Platform } from 'react-native';

import { mediaSource } from '../api/client.ts';

/**
 * Hand a finished film to the system share sheet (Save to Photos, Messages,
 * AirDrop and so on). The file is fetched into the cache first, with the
 * studio's access code, because share sheets take local files only. The
 * browser build has no share sheet for files, so it opens the video.
 */
export async function shareFilm(path: string, name: string, onProgress?: (fraction: number) => void) {
  const source = mediaSource(path);
  if (Platform.OS === 'web' || !(await Sharing.isAvailableAsync())) {
    await Linking.openURL(source.uri);
    return;
  }
  const destination = new File(Paths.cache, `${name}.mp4`);
  const file = destination.exists
    ? destination
    : await File.downloadFileAsync(source.uri, destination, {
        headers: source.headers,
        idempotent: true,
        onProgress: ({ bytesWritten, totalBytes }) => totalBytes > 0 && onProgress?.(bytesWritten / totalBytes),
      });
  await Sharing.shareAsync(file.uri, { mimeType: 'video/mp4', UTI: 'public.mpeg-4', dialogTitle: 'Share your film' });
}
