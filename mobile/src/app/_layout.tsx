import { Anton_400Regular } from '@expo-google-fonts/anton';
import { Archivo_400Regular, Archivo_500Medium, Archivo_600SemiBold, Archivo_700Bold } from '@expo-google-fonts/archivo';
import { Catamaran_900Black } from '@expo-google-fonts/catamaran';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { color } from '@/design/tokens';
import { queryKeys } from '@/api/queries';
import { timelineKeys } from '@/api/timeline';
import { onFilmChange } from '@/local/films';
import { startRunner } from '@/local/jobs';
import { loadKeys, useKeys } from '@/local/keys';
import { loadChoices } from '@/state/choices';
import { loadDrafts } from '@/state/drafts';
import { loadLibrary } from '@/state/library';
import { earlierPerformers, loadMotion } from '@/state/motion';
import { loadNewFilm } from '@/state/newFilm';

void SplashScreen.preventAutoHideAsync();

/** Refresh what screens show whenever the on-phone store changes. */
function bridge(client: QueryClient) {
  return onFilmChange((film, what) => {
    if (what === 'films') {
      void client.invalidateQueries({ queryKey: queryKeys.films });
      void client.invalidateQueries({ queryKey: timelineKeys.film(film) });
    }
    if (what === 'timeline') void client.invalidateQueries({ queryKey: timelineKeys.sequence(film) });
    if (what === 'exports') void client.invalidateQueries({ queryKey: timelineKeys.exports(film) });
    if (what === 'story') void client.invalidateQueries({ queryKey: timelineKeys.story(film) });
    if (what === 'jobs') void client.invalidateQueries({ queryKey: timelineKeys.items(film) });
  });
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Anton_400Regular,
    Archivo_400Regular,
    Archivo_500Medium,
    Archivo_600SemiBold,
    Archivo_700Bold,
    Catamaran_900Black,
  });
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } }),
  );

  const keysLoaded = useKeys((s) => s.loaded);
  useEffect(() => {
    void loadKeys();
    void loadDrafts();
    void loadChoices();
    // The library first: it takes over photos the motion setup used to keep.
    void loadLibrary(earlierPerformers).then(loadMotion);
    void loadNewFilm();
  }, []);
  useEffect(() => bridge(queryClient), [queryClient]);
  // Shots started before the app last closed are collected once the keys are in.
  useEffect(() => (keysLoaded ? startRunner() : undefined), [keysLoaded]);

  const ready = (fontsLoaded || fontError !== null) && keysLoaded;
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: color.bg }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <StatusBar style="light" />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg }, animation: 'slide_from_right' }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="settings" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
            <Stack.Screen name="start" options={{ presentation: 'fullScreenModal', animation: 'slide_from_bottom' }} />
            <Stack.Screen name="new" options={{ presentation: 'fullScreenModal', animation: 'slide_from_bottom' }} />
            <Stack.Screen name="play" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
            <Stack.Screen name="film/[id]" />
            <Stack.Screen name="library" />
            <Stack.Screen
              name="new-cast"
              options={{ presentation: 'formSheet', sheetAllowedDetents: [0.92], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
            />
            <Stack.Screen
              name="library-item"
              options={{ presentation: 'formSheet', sheetAllowedDetents: [0.92], sheetGrabberVisible: true, sheetCornerRadius: 24, contentStyle: { backgroundColor: color.bg } }}
            />
          </Stack>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
