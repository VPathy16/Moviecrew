import { CopyCheck, FolderOpen, Trash2 } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import type { Clip } from '@/api/schema';
import { color, hitTarget, radius, space, type } from '@/design/tokens';
import { SCALE } from '@/lib/edits';
import { INKS, opens, TITLE_SECONDS, TITLE_STYLES, TRANSITION_SECONDS, TRANSITIONS, type Music, type Title, type Transition } from '@/lib/layers';
import { timecode, toFrames, toSeconds, type Rate } from '@/lib/timeline';

import { ChoiceRow } from '../ChoiceRow';
import { IconButton } from '../IconButton';
import { ScalePressable } from '../Pressable';
import { PanelFrame } from './PanelFrame';
import { Slider } from './Slider';

/** The tools for what is added to a film: words, music, and the ways from one clip into the next. */

const percent = (n: number) => `${Math.round(n * 100)}%`;
const brief = (seconds: number) => `${seconds.toFixed(1)}s`;

type TitlePart = 'words' | 'look' | 'colour' | 'size' | 'time';
const PARTS: readonly { value: TitlePart; label: string }[] = [
  { value: 'words', label: 'Words' },
  { value: 'look', label: 'Look' },
  { value: 'colour', label: 'Colour' },
  { value: 'size', label: 'Size' },
  { value: 'time', label: 'Time' },
];

type TitleProps = {
  title: Title;
  rate: Rate;
  /** The film's length in frames. */
  total: number;
  /** Shows a change on the preview without keeping it. */
  onTry: (title: Title) => void;
  onKeep: (title: Title, label: string) => void;
  onDelete: () => void;
  onClose: () => void;
};

export function TitlePanel({ title, rate, total, onTry, onKeep, onDelete, onClose }: TitleProps) {
  const [part, setPart] = useState<TitlePart>('words');
  const [text, setText] = useState(title.text);
  /** The words as they are on the timeline. */
  const kept = useRef(title.text);
  const keep = (patch: Partial<Title>, label: string) => {
    kept.current = text;
    onKeep({ ...title, text, ...patch }, label);
  };
  const attempt = (patch: Partial<Title>) => onTry({ ...title, text, ...patch });
  // Closing the tools doesn't end the typing first, so words still being written are kept however they close.
  const finish = useRef(() => {});
  useEffect(() => {
    finish.current = () => (text.trim() && text !== kept.current ? keep({}, 'Write title') : undefined);
  });
  useEffect(() => () => finish.current(), []);
  const start = toSeconds(title.start, rate);
  const length = toSeconds(title.frames, rate);
  const film = toSeconds(total, rate);
  const longest = Math.max(TITLE_SECONDS.min * 2, Math.min(TITLE_SECONDS.max, film));
  const frames = (seconds: number) => Math.max(1, toFrames(seconds, rate));
  return (
    <PanelFrame title="Title" hint={text ? 'Drag, pinch or twist it on the picture.' : undefined} onClose={onClose} extra={<IconButton icon={Trash2} label="Delete title" variant="plain" onPress={() => {
              kept.current = text;
              onDelete();
            }} />}>
      <ChoiceRow label="What to change" options={PARTS} value={part} onChange={setPart} />
      {part === 'words' ? (
        <TextInput
          value={text}
          onChangeText={(words) => {
            setText(words);
            onTry({ ...title, text: words });
          }}
          onEndEditing={() => finish.current()}
          autoFocus={!title.text}
          multiline
          submitBehavior="blurAndSubmit"
          returnKeyType="done"
          maxLength={120}
          placeholder="Write your title"
          placeholderTextColor={color.textSecondary}
          selectionColor={color.accent}
          accessibilityLabel="The title’s words"
          style={[type.body, styles.input]}
        />
      ) : null}
      {part === 'look' ? <ChoiceRow label="Look" options={TITLE_STYLES} value={title.style} onChange={(style) => keep({ style }, 'Change title look')} /> : null}
      {part === 'colour' ? (
        <View style={styles.inks} accessibilityRole="radiogroup" accessibilityLabel="Colour">
          {INKS.map(({ name, ink }) => (
            <ScalePressable
              key={ink}
              accessibilityRole="radio"
              accessibilityLabel={name}
              accessibilityState={{ checked: ink === title.ink }}
              haptic="selection"
              onPress={() => keep({ ink }, 'Change title colour')}
              style={[styles.ink, { backgroundColor: ink }, ink === title.ink && styles.inkOn]}
            />
          ))}
        </View>
      ) : null}
      {part === 'size' ? (
        <>
          <Slider
            label="Size"
            text={percent(title.scale)}
            value={Math.log2(title.scale)}
            min={Math.log2(SCALE.min)}
            max={Math.log2(SCALE.max)}
            rest={0}
            onChange={(v) => attempt({ scale: 2 ** v })}
            onDone={(v) => keep({ scale: 2 ** v }, 'Resize title')}
          />
          <Slider label="Angle" text={`${Math.round(title.angle)}°`} value={title.angle} min={-180} max={180} rest={0} onChange={(v) => attempt({ angle: Math.round(v) })} onDone={(v) => keep({ angle: Math.round(v) }, 'Turn title')} />
        </>
      ) : null}
      {part === 'time' ? (
        <>
          <Slider
            label="Starts"
            text={brief(start)}
            value={start}
            min={0}
            max={Math.max(0.1, film - TITLE_SECONDS.min)}
            rest={0}
            onChange={(v) => attempt({ start: toFrames(v, rate) })}
            onDone={(v) => keep({ start: toFrames(v, rate) }, 'Move title')}
          />
          <Slider
            label="Lasts"
            text={brief(length)}
            value={Math.min(length, longest)}
            min={TITLE_SECONDS.min}
            max={longest}
            rest={TITLE_SECONDS.min}
            onChange={(v) => attempt({ frames: frames(v) })}
            onDone={(v) => keep({ frames: frames(v) }, 'Change title length')}
          />
          <ChoiceRow
            label="How it comes and goes"
            options={[
              { value: 1, label: 'Fades in and out' },
              { value: 0, label: 'Appears at once' },
            ]}
            value={title.fade ? 1 : 0}
            onChange={(fade) => keep({ fade: fade === 1 }, 'Change title fade')}
          />
        </>
      ) : null}
    </PanelFrame>
  );
}

type MusicProps = {
  music: Music;
  onTry: (music: Music) => void;
  onKeep: (music: Music, label: string) => void;
  onSwap: () => void;
  onDelete: () => void;
  onClose: () => void;
};

export function MusicPanel({ music, onTry, onKeep, onSwap, onDelete, onClose }: MusicProps) {
  const latest = Math.max(1, music.seconds - 1);
  return (
    <PanelFrame
      title="Music"
      hint={music.name}
      onClose={onClose}
      extra={
        <>
          <IconButton icon={FolderOpen} label="Choose another song" variant="plain" onPress={onSwap} />
          <IconButton icon={Trash2} label="Take the music off" variant="plain" onPress={onDelete} />
        </>
      }
    >
      <Slider label="Volume" text={percent(music.volume)} value={music.volume} min={0} max={1} rest={0} onChange={(volume) => onTry({ ...music, volume })} onDone={(volume) => onKeep({ ...music, volume }, 'Change music volume')} />
      <Slider
        label="Starts at"
        text={timecode(music.start)}
        value={Math.min(music.start, latest)}
        min={0}
        max={latest}
        rest={0}
        onChange={(start) => onTry({ ...music, start })}
        onDone={(start) => onKeep({ ...music, start }, 'Move music')}
      />
      <ChoiceRow
        label="How the music comes and goes"
        options={[
          { value: 1, label: 'Fades in and out' },
          { value: 0, label: 'No fade' },
        ]}
        value={music.fade ? 1 : 0}
        onChange={(fade) => onKeep({ ...music, fade: fade === 1 }, 'Change music fade')}
      />
    </PanelFrame>
  );
}

type TransitionProps = {
  clip: Clip;
  /** The film's first clip, which has no clip before it to leave. */
  first: boolean;
  many: boolean;
  onTry: (transition: Transition | undefined) => void;
  onKeep: (transition: Transition | undefined, label: string) => void;
  onKeepAll: (transition: Transition | undefined, label: string) => void;
  onClose: () => void;
};

export function TransitionPanel({ clip, first, many, onTry, onKeep, onKeepAll, onClose }: TransitionProps) {
  const { transition } = clip;
  const seconds = transition?.seconds ?? TRANSITION_SECONDS.usual;
  return (
    <PanelFrame
      title={first ? 'How the film opens' : 'Into this shot'}
      onClose={onClose}
      extra={many && !first ? <IconButton icon={CopyCheck} label="Use between every clip" variant="plain" onPress={() => onKeepAll(transition, 'Set every transition')} /> : null}
    >
      <ChoiceRow
        label="Transition"
        options={[{ value: 'cut', label: first ? 'Straight in' : 'Cut' } as const, ...TRANSITIONS.filter((t) => !first || opens(t.value)).map((t) => (first && t.value === 'black' ? { ...t, label: 'From black' } : t))]}
        value={transition?.kind ?? 'cut'}
        onChange={(kind) => onKeep(kind === 'cut' ? undefined : { kind, seconds }, 'Change transition')}
      />
      {transition ? (
        <Slider
          label="Lasts"
          text={brief(seconds)}
          value={seconds}
          min={TRANSITION_SECONDS.min}
          max={TRANSITION_SECONDS.max}
          rest={TRANSITION_SECONDS.usual}
          onChange={(v) => onTry({ ...transition, seconds: v })}
          onDone={(v) => onKeep({ ...transition, seconds: v }, 'Change transition length')}
        />
      ) : null}
    </PanelFrame>
  );
}

const styles = StyleSheet.create({
  input: { minHeight: hitTarget, maxHeight: 84, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md, backgroundColor: color.surfaceRaised, color: color.text },
  inks: { flexDirection: 'row', gap: space.md, paddingVertical: space.xs },
  ink: { width: 40, height: 40, borderRadius: 20, borderWidth: 2, borderColor: color.hairlineStrong },
  inkOn: { borderWidth: 4, borderColor: color.accent },
});
