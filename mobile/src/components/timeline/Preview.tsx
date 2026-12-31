import { useEventListener } from 'expo';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Easing, useSharedValue, withTiming } from 'react-native-reanimated';

import type { Sequence } from '@/api/schema';
import { color } from '@/design/tokens';
import { colourFilters, colourOf, framingOf, speedOf, volumeOf, type Framing } from '@/lib/edits';
import { covers, type Title } from '@/lib/layers';
import { activeTake, clipStarts, locate, offsetAt, toFrames, toSeconds } from '@/lib/timeline';
import { mediaUri } from '@/local/media';
import { useShape } from '@/local/useShape';

import { Text } from '../Text';
import { CoverLayer } from './CoverLayer';
import { Picture } from './Picture';
import { TitleLayer } from './TitleLayer';
import { useMusic } from './useMusic';

type Props = {
  sequence: Sequence;
  /** Timeline frame to show. Changing it while paused seeks. */
  frame: number;
  playing: boolean;
  onFrame: (frame: number) => void;
  onEnded: () => void;
  /** Fingers have moved, sized or turned the picture. Without it the picture can't be touched. */
  onFraming?: (clipId: string, framing: Framing) => void;
  /** One finger moves the picture too; otherwise it takes two, so a stray touch changes nothing. */
  adjusting?: boolean;
  /** The title whose tools are open. */
  editing?: string | null;
  onTitle?: (title: Title) => void;
  onOpenTitle?: (id: string) => void;
};

/** How often the player says where it is, and how far ahead of that a transition may run, in seconds. */
const TICK = 1 / 15;
const AHEAD = TICK * 1.5;
/** How close to where it was sent the player must be, in seconds. */
const NEAR = 0.6;
/** How long before a transition its pictures are made ready. */
const READY = 3;

/** The player is an imperative native object; seeking is a command to it, not React state. */
function seek(player: VideoPlayer, seconds: number) {
  player.currentTime = seconds;
}

/** Sets the player to run and sound as the clip does. A phone can't play louder than the recording, so that is only heard in the saved film. */
function dress(player: VideoPlayer, speed: number, volume: number) {
  player.playbackRate = speed;
  player.volume = Math.min(1, volume);
  player.muted = volume === 0;
}

/**
 * Plays the edit, clip after clip, in one player. The media of the clip
 * under the playhead is loaded and seeked to the trimmed frame; while
 * playing, time updates move the playhead and the next clip is loaded when
 * one runs past its out point.
 */
export function Preview({ sequence, frame, playing, onFrame, onEnded, onFraming, adjusting = false, editing = null, onTitle, onOpenTitle }: Props) {
  const player = useVideoPlayer(null, (p) => {
    p.timeUpdateEventInterval = TICK;
    p.loop = false;
  });
  const [box, setBox] = useState({ width: 0, height: 0 });
  const loaded = useRef<{ clipId: string; mediaId: string } | null>(null);
  const reported = useRef(frame);
  /** Counts the videos opened, so that one overtaken by another is left alone. */
  const turns = useRef(0);
  /** Where the player was sent, in seconds, until it is there. Before that its time says nothing about the film. */
  const awaited = useRef<number | null>(null);
  /** A video is being opened. The one before it stands still meanwhile, or it would run on past its cut. */
  const opening = useRef(false);
  const wanted = useRef(playing);
  const { rate, primary } = sequence;
  const { starts, total } = clipStarts(primary);

  const goTo = useCallback(
    (seconds: number) => {
      awaited.current = seconds;
      seek(player, seconds);
    },
    [player],
  );
  /** Puts a video in the player at a moment of it. */
  const load = useCallback(
    async (mediaId: string, seconds: number) => {
      const turn = ++turns.current;
      awaited.current = seconds;
      opening.current = true;
      player.pause();
      try {
        await player.replaceAsync({ uri: mediaUri(mediaId) });
      } finally {
        if (turn === turns.current) opening.current = false;
      }
      if (turn !== turns.current) return;
      goTo(seconds);
      if (wanted.current) player.play();
    },
    [goTo, player],
  );
  // The player speaks up too seldom for a smooth transition, so what lies over the film runs on a clock of its own between times.
  const clock = useSharedValue(frame);
  const perSecond = rate.num / rate.den;
  useEffect(() => {
    clock.set(frame);
    if (playing) clock.set(withTiming(frame + AHEAD * perSecond, { duration: AHEAD * 1000, easing: Easing.linear }));
  }, [clock, frame, perSecond, playing]);

  const playMusic = useMusic(sequence.music, playing, toSeconds(total, rate));
  useEffect(() => {
    if (playing) playMusic(toSeconds(frame, rate));
  }, [frame, playMusic, playing, rate]);

  const shown = locate(primary, Math.min(frame, Math.max(0, total - 1)))?.clip;
  const shape = useShape(shown ? activeTake(shown).media_id : null);
  const speed = shown ? speedOf(shown) : 1;
  const volume = shown ? volumeOf(shown) : 1;
  useEffect(() => dress(player, speed, volume), [player, speed, volume]);

  // Load and seek when the playhead lands somewhere this player is not.
  useEffect(() => {
    if (playing && loaded.current && Math.abs(frame - reported.current) <= 2) return;
    const at = locate(primary, Math.min(frame, Math.max(0, total - 1)));
    if (!at) return;
    const mediaId = activeTake(at.clip).media_id;
    const seconds = toSeconds(at.mediaFrame, rate);
    if (loaded.current?.mediaId !== mediaId) {
      loaded.current = { clipId: at.clip.id, mediaId };
      void load(mediaId, seconds);
    } else {
      loaded.current = { clipId: at.clip.id, mediaId };
      goTo(seconds);
    }
    reported.current = frame;
  }, [frame, goTo, load, playing, primary, rate, total]);

  useEffect(() => {
    wanted.current = playing;
    if (!playing) player.pause();
    else if (!opening.current) player.play();
  }, [player, playing]);

  const there = (seconds: number) => awaited.current === null || Math.abs(seconds - awaited.current) < NEAR;
  // Loading a video can put its speed back to normal, or stop one that was told to play too soon.
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status !== 'readyToPlay') return;
    dress(player, speed, volume);
    // A place asked for before the video was open can be lost.
    if (awaited.current !== null && !there(player.currentTime)) seek(player, awaited.current);
    if (playing && !opening.current) player.play();
  });
  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (!isPlaying && playing && awaited.current !== null && !opening.current) player.play();
  });

  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    if (!there(currentTime)) return;
    awaited.current = null;
    if (!playing || !loaded.current) return;
    const index = primary.findIndex((c) => c.id === loaded.current?.clipId);
    const clip = primary[index];
    if (!clip) return;
    const take = activeTake(clip);
    const mediaFrame = toFrames(currentTime, rate);
    if (mediaFrame >= take.source_out) {
      const next = primary[index + 1];
      if (!next) {
        player.pause();
        reported.current = total;
        onFrame(total);
        onEnded();
        return;
      }
      const nextFrame = starts[index + 1]!;
      reported.current = nextFrame;
      onFrame(nextFrame);
      const nextTake = activeTake(next);
      const same = loaded.current.mediaId === nextTake.media_id;
      loaded.current = { clipId: next.id, mediaId: nextTake.media_id };
      if (same) {
        // The other half of a split clip plays straight on.
        if (Math.abs(nextTake.source_in - mediaFrame) > 2) goTo(toSeconds(nextTake.source_in, rate));
        return;
      }
      void load(nextTake.media_id, toSeconds(nextTake.source_in, rate));
      return;
    }
    const timelineFrame = starts[index]! + offsetAt(clip, mediaFrame);
    reported.current = timelineFrame;
    onFrame(timelineFrame);
  });

  const [w = 16, h = 9] = sequence.canvas.aspect_ratio.split(':').map(Number);
  // The largest canvas-shaped box that fits the space the screen gives us.
  const fit = box.width && box.height ? Math.min(box.width, box.height * (w / h)) : 0;
  const stage = { width: fit, height: fit * (h / w) };
  const near = covers(primary).filter(({ keys }) => frame >= keys[0]!.at - READY * perSecond && frame < keys.at(-1)!.at);
  return (
    <View style={styles.area} onLayout={(e) => setBox(e.nativeEvent.layout)}>
      <View style={[styles.frame, stage]}>
        {shown ? (
          <Picture
            stage={stage}
            shape={shape ?? { width: w, height: h }}
            framing={framingOf(shown)}
            filmFit={sequence.canvas.fit}
            filter={colourFilters(colourOf(shown))}
            adjusting={adjusting}
            onFraming={onFraming ? (framing) => onFraming(shown.id, framing) : undefined}
          >
            {/* Only a texture can be turned, sized and recoloured with the view it is in. */}
            <VideoView player={player} style={styles.video} contentFit="fill" surfaceType="textureView" nativeControls={false} />
          </Picture>
        ) : (
          <View style={styles.empty}>
            <Text variant="caption" tone="secondary">
              Your film plays here
            </Text>
          </View>
        )}
        {near.map((cover) => (
          <CoverLayer key={cover.id} cover={cover} sequence={sequence} stage={stage} clock={clock} />
        ))}
        {(sequence.titles ?? [])
          .filter((t) => t.id === editing || (frame >= t.start - READY * perSecond && frame < t.start + t.frames))
          .map((t) => (
            <TitleLayer
              key={t.id}
              title={t}
              total={total}
              aspectRatio={sequence.canvas.aspect_ratio}
              stage={stage}
              clock={clock}
              editing={t.id === editing}
              onChange={onTitle}
              onOpen={onOpenTitle ? () => onOpenTitle(t.id) : undefined}
            />
          ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  area: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  frame: {
    backgroundColor: '#000',
    overflow: 'hidden',
    alignSelf: 'center',
  },
  video: { width: '100%', height: '100%' },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.ink,
  },
});
