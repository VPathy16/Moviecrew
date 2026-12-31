import { useEffect, useState } from 'react';

import { filmstripTile } from './media';

/** A still from a video on the phone, at `second`; null until it is ready. */
export function useTile(mediaId: string | null | undefined, second = 0) {
  const [tile, setTile] = useState<{ key: string; uri: string } | null>(null);
  const key = `${mediaId}-${second}`;
  useEffect(() => {
    if (!mediaId) return;
    let alive = true;
    filmstripTile(mediaId, second)
      .then((uri) => alive && setTile({ key, uri }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [mediaId, second, key]);
  return tile?.key === key ? tile.uri : null;
}
