import { useEffect } from 'react';
import { usePanGesture, usePinchGesture, useRotationGesture, useSimultaneousGestures } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { settle, type Placed } from '@/lib/edits';

type Props<T extends Placed> = {
  value: T;
  /** The film's frame on the screen. */
  stage: { width: number; height: number };
  /** How many fingers it takes to move it. */
  fingers: 1 | 2;
  /** All fingers have left, with something changed. Without it, nothing can be touched. */
  onDone?: (value: T) => void;
};

/**
 * Moves, sizes and turns something in the film's frame. It follows the
 * fingers on the UI thread and reports once they have all left. `loose` is
 * where they have it, before it is settled on straight or centred.
 */
export function useFingers<T extends Placed>({ value, stage: { width, height }, fingers, onDone }: Props<T>) {
  const loose = useSharedValue(value);
  const touching = useSharedValue(0);
  const key = JSON.stringify(value);

  // Follow edits made elsewhere, but never fight the fingers.
  useEffect(() => {
    if (!touching.get()) loose.set(JSON.parse(key) as T);
  }, [key, loose, touching]);

  const enabled = onDone !== undefined;
  const report = (next: T) => {
    if (JSON.stringify(next) !== key) onDone?.(next);
  };
  const down = () => {
    'worklet';
    if (!touching.get()) loose.set(settle(loose.get()));
    touching.set(touching.get() + 1);
  };
  const up = () => {
    'worklet';
    touching.set(Math.max(0, touching.get() - 1));
    if (touching.get()) return;
    loose.set(settle(loose.get()));
    scheduleOnRN(report, loose.get());
  };
  const pan = usePanGesture({
    enabled,
    onActivate: down,
    onDeactivate: up,
    minPointers: fingers,
    averageTouches: true,
    onUpdate: (e) => {
      'worklet';
      const f = loose.get();
      loose.set({ ...f, x: f.x + e.changeX / width, y: f.y + e.changeY / height });
    },
  });
  const pinch = usePinchGesture({
    enabled,
    onActivate: down,
    onDeactivate: up,
    onUpdate: (e) => {
      'worklet';
      const f = loose.get();
      // What is between the fingers stays there.
      const x = e.focalX / width - 0.5;
      const y = e.focalY / height - 0.5;
      loose.set({ ...f, scale: f.scale * e.scaleChange, x: x + (f.x - x) * e.scaleChange, y: y + (f.y - y) * e.scaleChange });
    },
  });
  const twist = useRotationGesture({
    enabled,
    onActivate: down,
    onDeactivate: up,
    onUpdate: (e) => {
      'worklet';
      const f = loose.get();
      loose.set({ ...f, angle: f.angle + (e.rotationChange * 180) / Math.PI });
    },
  });
  return { gesture: useSimultaneousGestures(pan, pinch, twist), loose, touching };
}
