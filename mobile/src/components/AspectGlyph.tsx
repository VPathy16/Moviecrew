import { View } from 'react-native';

import { color } from '@/design/tokens';

/** The frame shape drawn to scale inside a fixed box, so 16:9 and 9:16 read at a glance. */
export function AspectGlyph({ ratio, box = 44, active }: { ratio: string; box?: number; active?: boolean }) {
  const [w = 16, h = 9] = ratio.split(':').map(Number);
  const scale = box / Math.max(w, h);
  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }} accessible={false}>
      <View
        style={{
          width: w * scale,
          height: h * scale,
          borderRadius: 4,
          borderWidth: 1.5,
          borderColor: active ? color.accent : color.textSecondary,
          backgroundColor: active ? color.accentSoft : 'transparent',
        }}
      />
    </View>
  );
}
