import { Trash2 } from 'lucide-react-native';
import { Alert } from 'react-native';

import { removeItem } from '@/local/library';
import { nameOf, type LibraryItem } from '@/lib/library';

import { IconButton } from './IconButton';

export function askRemove(item: LibraryItem, done?: () => void) {
  Alert.alert(`Remove ${nameOf(item)}?`, 'It leaves your library and every film’s cast. Shots already made stay.', [
    { text: 'Keep', style: 'cancel' },
    {
      text: 'Remove',
      style: 'destructive',
      onPress: () => {
        done?.();
        removeItem(item.id);
      },
    },
  ]);
}

export const RemoveItem = ({ item, done }: { item: LibraryItem; done?: () => void }) => (
  <IconButton icon={Trash2} label="Remove from library" onPress={() => askRemove(item, done)} />
);
