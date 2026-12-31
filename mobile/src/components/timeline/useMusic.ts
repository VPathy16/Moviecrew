import { useVideoPlayer, type VideoPlayer } from 'expo-video';
import { useCallback, useEffect } from 'react';

import { musicFade, musicLength, type Music } from '@/lib/layers';
import { mediaUri } from '@/local/media';

/** How far the song may run ahead of the picture before it is pulled back. A jump is heard, a small slip isn't. */
const SLACK = 0.4;

const setVolume = (player: VideoPlayer, volume: number) => {
  player.volume = volume;
};
const setTime = (player: VideoPlayer, seconds: number) => {
  player.currentTime = seconds;
};

/** Plays the film's song beside the preview. Answers with a function to call with the film's time as it plays. */
export function useMusic(music: Music | undefined, playing: boolean, length: number) {
  const uri = music ? mediaUri(music.media_id) : null;
  const player = useVideoPlayer(uri, (p) => {
    p.audioMixingMode = 'mixWithOthers';
    p.loop = false;
  });
  const heard = music ? musicLength(music, length) : 0;

  useEffect(() => {
    if (!playing) player.pause();
  }, [player, playing]);

  return useCallback(
    (seconds: number) => {
      if (!music) return;
      if (seconds >= heard) {
        player.pause();
        return;
      }
      // A phone can't play it louder than it was recorded.
      setVolume(player, Math.min(1, music.volume * musicFade(music, seconds, heard)));
      const wanted = music.start + seconds;
      if (!player.playing || Math.abs(player.currentTime - wanted) > SLACK) setTime(player, wanted);
      if (!player.playing) player.play();
    },
    [heard, music, player],
  );
}
