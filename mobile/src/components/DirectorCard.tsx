import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet, View } from 'react-native';

import type { DirectorStyle, Genre, Tier } from '@/api/schema';
import { color, space } from '@/design/tokens';
import { perSecond } from '@/lib/pricing';

import { Chip } from './Chip';
import { CostMarks } from './CostMarks';
import { SelectableCard } from './SelectableCard';
import { Text } from './Text';

type Props = {
  style: DirectorStyle;
  tier: Tier;
  level: 1 | 2 | 3;
  genres: readonly Genre[];
  selected: boolean;
  onPress: () => void;
};

export function DirectorCard({ style: d, tier, level, genres, selected, onPress }: Props) {
  const [light, deep] = d.palette;
  const suits = d.suits.map((id) => genres.find((g) => g.id === id)?.label).filter(Boolean) as string[];
  return (
    <SelectableCard
      selected={selected}
      onPress={onPress}
      label={`${d.label}. ${d.tagline}. ${tier.label} tier, ${perSecond(tier.usd_per_second)}`}
      hint={d.look}
    >
      <LinearGradient
        colors={[`${light}38`, `${deep}26`, `${deep}00`]}
        locations={[0, 0.45, 0.8]}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.6, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.body}>
        <View style={styles.heading}>
          <Text variant="cardTitle">{d.label}</Text>
          <Text variant="bodyStrong" tone="secondary">
            {d.tagline}
          </Text>
        </View>
        <Text variant="caption" tone="secondary" numberOfLines={3}>
          {d.look}
        </Text>
        <View style={styles.chips}>
          {suits.map((label) => (
            <Chip key={label} label={label} />
          ))}
        </View>
        <View style={styles.divider} />
        <View style={styles.footer}>
          <View style={styles.tier}>
            <CostMarks level={level} />
            <Text variant="caption" tone="secondary">
              {tier.label} · {tier.resolution}
              {tier.audio ? ' · sound' : ''}
            </Text>
          </View>
          <Text variant="numeric">{perSecond(tier.usd_per_second)}</Text>
        </View>
      </View>
    </SelectableCard>
  );
}

const styles = StyleSheet.create({
  body: { padding: space.xl, gap: space.md },
  heading: { gap: space.xxs, paddingRight: space.xxxl },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.hairline },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tier: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
