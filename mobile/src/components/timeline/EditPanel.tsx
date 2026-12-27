import { Check, CopyCheck, Expand, FlipVertical2, RotateCcw, RotateCw, Shrink, Volume2, VolumeX } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import type { Clip, Sequence } from '@/api/schema';
import { color, gutter, radius, space } from '@/design/tokens';
import {
  COLOUR,
  colourOf,
  FRAMING,
  framingOf,
  LOOKS,
  mirrored,
  refitted,
  sameColour,
  sameFraming,
  SCALE,
  speedOf,
  SPEEDS,
  turned,
  VOLUME_MAX,
  volumeOf,
  volumePatch,
  type Colour,
} from '@/lib/edits';
import type { ClipEdit } from '@/lib/sequence';
import { clipFrames, toSeconds, type Rate } from '@/lib/timeline';

import { ChoiceRow } from '../ChoiceRow';
import { IconButton } from '../IconButton';
import { Text } from '../Text';
import { Slider } from './Slider';
import { ToolButton } from './ToolButton';

export type Panel = 'size' | 'speed' | 'sound' | 'colour' | 'shape';

type ClipProps = {
  clip: Clip;
  /** Shows a value on the preview while the finger is still down. */
  onTry: (patch: ClipEdit) => void;
  /** Keeps it, as one step that can be undone. */
  onKeep: (patch: ClipEdit, label: string) => void;
};
type Props = ClipProps & {
  panel: Panel;
  rate: Rate;
  canvas: Sequence['canvas'];
  /** More than one clip, so an edit can be used on all of them. */
  many: boolean;
  onKeepAll: (patch: ClipEdit, label: string) => void;
  onCanvas: (canvas: { aspect_ratio: string; fit: string }) => void;
  onClose: () => void;
};

const percent = (n: number) => `${Math.round(n * 100)}%`;

/** One kind of edit, in place of the tools, so the picture stays in view while it changes. */
export function EditPanel({ panel, rate, canvas, many, onKeepAll, onCanvas, onClose, ...props }: Props) {
  const { clip, onKeep } = props;
  const everywhere = (patch: ClipEdit, label: string) =>
    many ? <IconButton icon={CopyCheck} label="Use on every clip" variant="plain" onPress={() => onKeepAll(patch, label)} /> : null;
  switch (panel) {
    case 'size':
      return (
        <Frame title="Size" hint="Pinch, drag or twist the picture." onClose={onClose} onReset={() => onKeep({ framing: undefined }, 'Reset size')} resettable={!sameFraming(framingOf(clip), FRAMING)}>
          <SizeTools {...props} />
        </Frame>
      );
    case 'speed':
      return (
        <Frame
          title="Speed"
          hint={`Lasts ${toSeconds(clipFrames(clip), rate).toFixed(1)} seconds.`}
          onClose={onClose}
          onReset={() => onKeep({ speed: undefined }, 'Reset speed')}
          resettable={speedOf(clip) !== 1}
          extra={everywhere({ speed: clip.speed }, 'Set every speed')}
        >
          <ChoiceRow
            label="Speed"
            options={SPEEDS.map((value) => ({ value, label: `${value}×` }))}
            value={speedOf(clip)}
            onChange={(speed) => onKeep({ speed: speed === 1 ? undefined : speed }, 'Change speed')}
          />
        </Frame>
      );
    case 'sound':
      return (
        <Frame
          title="Sound"
          hint={volumeOf(clip) > 1 ? 'You’ll hear it louder in the saved film.' : undefined}
          onClose={onClose}
          onReset={() => onKeep({ mute: false, gain_db: 0 }, 'Reset sound')}
          resettable={volumeOf(clip) !== 1}
          extra={everywhere({ mute: clip.mute, gain_db: clip.gain_db }, 'Set every sound')}
        >
          <SoundTools {...props} />
        </Frame>
      );
    case 'colour':
      return (
        <Frame
          title="Colour"
          onClose={onClose}
          onReset={() => onKeep({ colour: undefined }, 'Reset colour')}
          resettable={!sameColour(colourOf(clip), COLOUR)}
          extra={everywhere({ colour: clip.colour }, 'Colour every clip')}
        >
          <ColourTools {...props} />
        </Frame>
      );
    case 'shape':
      return (
        <Frame title="Film shape" hint="For the whole film." onClose={onClose}>
          <ChoiceRow
            label="Shape"
            options={SHAPES}
            value={canvas.aspect_ratio}
            onChange={(aspect_ratio) => onCanvas({ aspect_ratio, fit: canvas.fit })}
          />
          <ChoiceRow
            label="Clips of another shape"
            options={[
              { value: 'cover', label: 'Fill the frame' },
              { value: 'contain', label: 'Show it all' },
            ]}
            value={canvas.fit}
            onChange={(fit) => onCanvas({ aspect_ratio: canvas.aspect_ratio, fit })}
          />
        </Frame>
      );
  }
}

const SHAPES = [
  { value: '16:9', label: 'Wide 16:9' },
  { value: '9:16', label: 'Upright 9:16' },
  { value: '1:1', label: 'Square' },
  { value: '4:3', label: '4:3' },
  { value: '3:4', label: '3:4' },
  { value: '21:9', label: 'Cinema 21:9' },
];

type FrameProps = { title: string; hint?: string; children: ReactNode; extra?: ReactNode; resettable?: boolean; onReset?: () => void; onClose: () => void };

function Frame({ title, hint, children, extra, resettable = false, onReset, onClose }: FrameProps) {
  return (
    <View style={styles.panel}>
      <View style={styles.head}>
        <View style={styles.grow}>
          <Text variant="cardTitle">{title}</Text>
          {hint ? (
            <Text variant="caption" tone="secondary" numberOfLines={1}>
              {hint}
            </Text>
          ) : null}
        </View>
        {extra}
        {onReset ? <IconButton icon={RotateCcw} label={`Reset ${title.toLowerCase()}`} variant="plain" disabled={!resettable} onPress={onReset} /> : null}
        <IconButton icon={Check} label="Done" variant="accent" onPress={onClose} />
      </View>
      {children}
    </View>
  );
}

function SizeTools({ clip, onTry, onKeep }: ClipProps) {
  const f = framingOf(clip);
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tools}>
        <ToolButton icon={Expand} label="Fill" ground="raised" onPress={() => onKeep({ framing: refitted(f, 'cover') }, 'Fill the frame')} />
        <ToolButton icon={Shrink} label="Fit" ground="raised" onPress={() => onKeep({ framing: refitted(f, 'contain') }, 'Fit the frame')} />
        <ToolButton icon={RotateCw} label="Rotate" ground="raised" hint="A quarter turn clockwise" onPress={() => onKeep({ framing: turned(f) }, 'Rotate clip')} />
        <ToolButton icon={FlipVertical2} label="Mirror" ground="raised" onPress={() => onKeep({ framing: mirrored(f) }, 'Mirror clip')} />
      </ScrollView>
      <Slider
        label="Zoom"
        text={percent(f.scale)}
        // Equal steps feel equal: halving is as far from the middle as doubling.
        value={Math.log2(f.scale)}
        min={Math.log2(SCALE.min)}
        max={Math.log2(SCALE.max)}
        rest={0}
        onChange={(v) => onTry({ framing: { ...f, scale: 2 ** v } })}
        onDone={(v) => onKeep({ framing: { ...f, scale: 2 ** v } }, 'Resize clip')}
      />
      <Slider
        label="Angle"
        text={`${Math.round(f.angle)}°`}
        value={f.angle}
        min={-180}
        max={180}
        rest={0}
        onChange={(angle) => onTry({ framing: { ...f, angle: Math.round(angle) } })}
        onDone={(angle) => onKeep({ framing: { ...f, angle: Math.round(angle) } }, 'Rotate clip')}
      />
    </>
  );
}

function SoundTools({ clip, onTry, onKeep }: ClipProps) {
  const volume = volumeOf(clip);
  return (
    <View style={styles.sound}>
      <IconButton
        icon={clip.mute ? VolumeX : Volume2}
        label={clip.mute ? 'Turn the sound on' : 'Mute'}
        variant={clip.mute ? 'accent' : 'raised'}
        onPress={() => onKeep({ mute: !clip.mute }, clip.mute ? 'Turn sound on' : 'Mute clip')}
      />
      <View style={styles.grow}>
        <Slider
          label="Volume"
          text={percent(volume)}
          value={volume}
          min={0}
          max={VOLUME_MAX}
          rest={1}
          onChange={(v) => onTry(volumePatch(v))}
          onDone={(v) => onKeep(volumePatch(v), 'Change volume')}
        />
      </View>
    </View>
  );
}

const PARTS: readonly { value: keyof Colour; label: string; min: number; max: number }[] = [
  { value: 'brightness', label: 'Brightness', min: 0.4, max: 1.6 },
  { value: 'contrast', label: 'Contrast', min: 0.4, max: 1.6 },
  { value: 'saturation', label: 'Saturation', min: 0, max: 2 },
  { value: 'warmth', label: 'Warmth', min: 0, max: 1 },
];

function ColourTools({ clip, onTry, onKeep }: ClipProps) {
  const [part, setPart] = useState<keyof Colour>('brightness');
  const colour = colourOf(clip);
  const { label, min, max } = PARTS.find((p) => p.value === part)!;
  const look = LOOKS.find((l) => sameColour(l.colour, colour));
  return (
    <>
      <ChoiceRow
        label="Look"
        options={LOOKS.map(({ name }) => ({ value: name, label: name }))}
        value={look?.name ?? null}
        onChange={(name) => onKeep({ colour: name === 'None' ? undefined : LOOKS.find((l) => l.name === name)?.colour }, 'Change look')}
      />
      <ChoiceRow label="Adjust" options={PARTS} value={part} onChange={setPart} />
      <Slider
        key={part}
        label={label}
        text={percent(colour[part])}
        value={colour[part]}
        min={min}
        max={max}
        rest={COLOUR[part]}
        onChange={(v) => onTry({ colour: { ...colour, [part]: v } })}
        onDone={(v) => onKeep({ colour: { ...colour, [part]: v } }, 'Change colour')}
      />
    </>
  );
}

const styles = StyleSheet.create({
  panel: { gap: space.sm, marginHorizontal: gutter / 2, padding: space.md, borderRadius: radius.xl, backgroundColor: color.ink },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 46 },
  grow: { flex: 1 },
  tools: { gap: space.md },
  sound: { flexDirection: 'row', alignItems: 'center', gap: space.md },
});
