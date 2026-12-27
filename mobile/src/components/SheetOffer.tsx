import { UserRoundSearch } from 'lucide-react-native';
import { View } from 'react-native';

import { space } from '@/design/tokens';
import { draw } from '@/local/library';
import { needsSheet, type LibraryItem } from '@/lib/library';
import { usd } from '@/lib/pricing';
import { PICTURE_USD } from '@/providers/openrouter';
import { useLibrary } from '@/state/library';

import { Button } from './Button';
import { Text } from './Text';

type Props = {
  item: LibraryItem;
  /** The film's look, for drawing. */
  style?: string;
  disabled?: boolean;
  /** The main thing to do on this screen. */
  main?: boolean;
  /** Says whose sheet it is, where several people are offered one. */
  named?: boolean;
  /** Leaves out what it does, where another offer already says it. */
  brief?: boolean;
};

/** Makes a person's character sheet, from their photo or their description: the face up close and the whole figure from three sides. */
export function SheetOffer({ item, style, disabled, main, named, brief }: Props) {
  const drawing = useLibrary((s) => Boolean(s.drawing[item.id]));
  const failed = useLibrary((s) => s.failed[item.id]);
  const who = named && item.name.trim();
  return (
    <View style={{ gap: space.sm }}>
      <Button
        title={item.drawn ? 'New character sheet' : who ? `Character sheet: ${who}` : 'Character sheet'}
        detail={usd(PICTURE_USD)}
        icon={UserRoundSearch}
        variant={main ? 'primary' : item.drawn ? 'secondary' : 'cream'}
        loading={drawing}
        disabled={disabled}
        onPress={() => void draw(item.id, style)}
      />
      {failed ? (
        <Text variant="caption" tone="danger" accessibilityRole="alert">
          {failed}
        </Text>
      ) : null}
      {brief || item.drawn ? null : (
        <Text variant="caption" tone="secondary">
          {item.picture
            ? 'Draws this person’s face up close, and from the front, side and back, so every shot keeps to them. The photo goes to Google’s picture model through your OpenRouter account. Only use people who have agreed to it.'
            : 'Draws their face up close, and from the front, side and back. Add a photo, or describe them below.'}
        </Text>
      )}
    </View>
  );
}

/** Offers a character sheet for each person here who is known only from a photo. */
export function SheetOffers({ items, style }: { items: readonly LibraryItem[]; style?: string }) {
  const people = items.filter(needsSheet);
  if (!people.length) return null;
  return (
    <View style={{ gap: space.md }}>
      {people.map((item, i) => (
        <SheetOffer key={item.id} item={item} style={style} named={people.length > 1} brief={i < people.length - 1} />
      ))}
    </View>
  );
}
