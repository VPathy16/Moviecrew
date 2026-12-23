import { StyleSheet, View } from 'react-native';

import { color, space } from '@/design/tokens';

import { Text } from './Text';

/** Three dollar marks, the tier's ones lit: relative cost without reading a number. */
export function CostMarks({ level }: { level: 1 | 2 | 3 }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={['Low', 'Medium', 'High'][level - 1] + ' cost'}>
      {[1, 2, 3].map((n) => (
        <Text key={n} variant="numeric" style={{ color: n <= level ? color.text : color.textTertiary }}>
          $
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', gap: space.xxs } });
