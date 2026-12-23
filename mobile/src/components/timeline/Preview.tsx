import { useEventListener } from "expo";
import { useVideoPlayer, VideoView, type VideoPlayer } from "expo-video";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { mediaSource } from "@/api/client";
import type { Sequence } from "@/api/schema";
import { color, radius } from "@/design/tokens";
import {
  activeTake,
  clipStarts,
  locate,
  toFrames,
  toSeconds,
} from "@/lib/timeline";

import { Text } from "../Text";

type Props = {
  film: string;
  sequence: Sequence;
  /** Timeline frame to show. Changing it while paused seeks. */
  frame: number;
  playing: boolean;
  onFrame: (frame: number) => void;
  onEnded: () => void;
};

/** The player is an imperative native object; seeking is a command to it, not React state. */
function seek(player: VideoPlayer, seconds: number) {
  player.currentTime = seconds;
}

const mediaPath = (film: string, id: string) =>
  `/api/projects/${encodeURIComponent(film)}/film-media/${encodeURIComponent(id)}`;

/**
 * Plays the edit, clip after clip, in one player. The media of the clip
 * under the playhead is loaded and seeked to the trimmed frame; while
 * playing, time updates move the playhead and the next clip is loaded when
 * one runs past its out point. The final film still comes from the server's
 * export: this is a preview.
 */
export function Preview({
  film,
  sequence,
  frame,
  playing,
  onFrame,
  onEnded,
}: Props) {
  const player = useVideoPlayer(null, (p) => {
    p.timeUpdateEventInterval = 1 / 15;
    p.loop = false;
  });
  const [box, setBox] = useState({ width: 0, height: 0 });
  const loaded = useRef<{ clipId: string; mediaId: string } | null>(null);
  const reported = useRef(frame);
  const { rate, primary } = sequence;
  const { starts, total } = clipStarts(primary);

  // Load and seek when the playhead lands somewhere this player is not.
  useEffect(() => {
    if (playing && Math.abs(frame - reported.current) <= 2) return;
    const at = locate(primary, Math.min(frame, Math.max(0, total - 1)));
    if (!at) return;
    const mediaId = activeTake(at.clip).media_id;
    const seconds = toSeconds(at.mediaFrame, rate);
    if (loaded.current?.mediaId !== mediaId) {
      loaded.current = { clipId: at.clip.id, mediaId };
      void player
        .replaceAsync({
          ...mediaSource(mediaPath(film, mediaId)),
          useCaching: true,
        })
        .then(() => {
          seek(player, seconds);
          if (playing) player.play();
        });
    } else {
      loaded.current = { clipId: at.clip.id, mediaId };
      seek(player, seconds);
    }
    reported.current = frame;
  }, [film, frame, player, playing, primary, rate, total]);

  useEffect(() => {
    if (playing) player.play();
    else player.pause();
  }, [player, playing]);

  useEventListener(player, "timeUpdate", ({ currentTime }) => {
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
      loaded.current = { clipId: next.id, mediaId: nextTake.media_id };
      void player
        .replaceAsync({
          ...mediaSource(mediaPath(film, nextTake.media_id)),
          useCaching: true,
        })
        .then(() => {
          seek(player, toSeconds(nextTake.source_in, rate));
          player.play();
        });
      return;
    }
    const timelineFrame =
      starts[index]! + Math.max(0, mediaFrame - take.source_in);
    reported.current = timelineFrame;
    onFrame(timelineFrame);
  });

  const [w = 16, h = 9] = sequence.canvas.aspect_ratio.split(":").map(Number);
  // The largest canvas-shaped box that fits the space the screen gives us.
  const fit =
    box.width && box.height ? Math.min(box.width, box.height * (w / h)) : 0;
  return (
    <View style={styles.area} onLayout={(e) => setBox(e.nativeEvent.layout)}>
      <View style={[styles.frame, { width: fit, height: fit * (h / w) }]}>
        {primary.length ? (
          <VideoView
            player={player}
            style={StyleSheet.absoluteFill}
            contentFit="contain"
            nativeControls={false}
          />
        ) : (
          <View style={styles.empty}>
            <Text variant="caption" tone="tertiary">
              Your film plays here
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  area: { flex: 1, alignItems: "center", justifyContent: "center" },
  frame: {
    backgroundColor: "#000",
    borderRadius: radius.md,
    overflow: "hidden",
    alignSelf: "center",
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    borderRadius: radius.md,
  },
});
