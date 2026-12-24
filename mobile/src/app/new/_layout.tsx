import { Stack } from 'expo-router';

import { color } from '@/design/tokens';

export default function NewFilmLayout() {
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg }, animation: 'slide_from_right' }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="format" />
      <Stack.Screen name="director" />
      <Stack.Screen name="cast" />
      <Stack.Screen name="story" />
      <Stack.Screen name="review" />
    </Stack>
  );
}
