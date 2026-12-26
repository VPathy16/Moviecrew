import { UserRoundSearch } from 'lucide-react-native';
import { View } from 'react-native';

import { space } from '@/design/tokens';
import { draw } from '@/local/library';
import type { LibraryItem } from '@/lib/library';
import { usd } from '@/lib/pricing';
import { PICTURE_USD } from '@/providers/openrouter';
import { useLibrary } from '@/state/library';

import { Button } from './Button';
import { Text } from './Text';

/** Whether an entry is a person known only from a photo, which shows one side of them. */
export const needsSheet = (item: LibraryItem) => item.kind === 'person' && item.picture !== null && !item.drawn;

/** Turns a person's photo into a character sheet: the face up close and the whole figure from three sides. */
export function SheetOffer({ item, style, disabled }: { item: LibraryItem; style?: string; disabled?: boolean }) {
  const drawing = useLibrary((s) => Boolean(s.drawing[item.id]));
  return (
    <View style={{ gap: space.sm }}>
      <Button title="Make a character sheet" detail={usd(PICTURE_USD)} icon={UserRoundSearch} variant="cream" loading={drawing} disabled={disabled} onPress={() => void draw(item.id, style)} />
      <Text variant="caption" tone="secondary">
        Draws this person’s face up close, and from the front, side and back, so every shot keeps to them. The photo goes to Google’s picture model through your OpenRouter account. Only use people who have agreed to it.
      </Text>
    </View>
  );
}
