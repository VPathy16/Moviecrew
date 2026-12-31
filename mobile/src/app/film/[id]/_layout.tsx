import { Stack } from 'expo-router';

import { color } from '@/design/tokens';

export default function FilmLayout() {
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg } }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="timeline" options={{ animation: 'fade' }} />
      <Stack.Screen name="story" />
      <Stack.Screen
        name="shot"
        options={{ presentation: 'formSheet', sheetAllowedDetents: [0.92], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
      />
      <Stack.Screen
        name="generate"
        options={{ presentation: 'formSheet', sheetAllowedDetents: [0.92], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
      />
      <Stack.Screen
        name="motion"
        options={{ presentation: 'formSheet', sheetAllowedDetents: [0.92], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
      />
      <Stack.Screen
        name="swap"
        options={{ presentation: 'formSheet', sheetAllowedDetents: [0.92], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
      />
      <Stack.Screen
        name="cast"
        options={{ presentation: 'formSheet', sheetAllowedDetents: [0.92], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
      />
      <Stack.Screen
        name="trim"
        options={{ presentation: 'formSheet', sheetAllowedDetents: [0.5], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
      />
      <Stack.Screen
        name="export"
        options={{ presentation: 'formSheet', sheetAllowedDetents: [0.6, 0.92], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
      />
    </Stack>
  );
}
