import { useQuery } from '@tanstack/react-query';

import { grabFrame, mediaUri } from './media';
import { pictureSize } from './ownVideo';

/** The size a video plays at, turned the right way up; null until it is known. */
export function useShape(mediaId: string | null) {
  const { data } = useQuery({
    queryKey: ['shape', mediaId],
    // A still is already upright, unlike the sizes stored in a phone's video.
    queryFn: async () => pictureSize(await grabFrame(mediaUri(mediaId!), 0, 0.4)),
    enabled: mediaId !== null,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  return data ?? null;
}
