import { Redirect, useLocalSearchParams } from 'expo-router';

/** A film opens on its timeline. */
export default function FilmIndex() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={{ pathname: '/film/[id]/timeline', params: { id } }} />;
}
