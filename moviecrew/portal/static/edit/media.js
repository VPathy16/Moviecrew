// What the page knows about each media item: its editing proxy (building,
// ready, failed), its trusted frame count, and its filmstrip. Polls
// `proxy-info` while a proxy builds; requesting `/proxy` starts a build.

import { proxyFrameCount, rateText } from './model.js';

const POLL_MS = 1500;
const TILE_HEIGHT = 90; // proxy.FILMSTRIP_TILE_HEIGHT

export function createMediaService({ project, fetch, getRate, onChange }) {
  const base = `/api/projects/${encodeURIComponent(project)}/film-media`;
  const states = new Map(); // id -> {status, frames, proxyUrl, filmstrip, error}
  const items = new Map(); // id -> /videos item
  let serverMedia = {}; // the store's media map
  let rateKey = null;
  let timer = null;
  const waveforms = new Map(); // id -> peaks (0..1), [] for silence, or 'loading'

  const rate = () => getRate();
  const key = () => rateText(rate());

  function set(id, next) {
    states.set(id, next);
    onChange(id, next);
  }

  function resetIfRateChanged() {
    const now = key();
    if (rateKey !== null && rateKey !== now) states.clear();
    rateKey = now;
  }

  async function getJson(url) {
    try {
      const response = await fetch(url);
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { status: response.status, body };
    } catch {
      return { status: 0, body: null };
    }
  }

  async function startBuild(id, retry) {
    const url = `${base}/${encodeURIComponent(id)}/proxy?rate=${encodeURIComponent(key())}${retry ? '&retry=true' : ''}`;
    const controller = new AbortController();
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (response.status === 200) {
        controller.abort(); // already built: we only wanted to start it
        return { status: 'ready' };
      }
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (response.status === 202) return { status: 'building' };
      return { status: 'failed', error: (body && body.detail) || 'This clip could not be prepared for editing.' };
    } catch {
      return { status: 'failed', error: 'Could not reach the server to prepare this clip.' };
    }
  }

  async function check(id) {
    const info = await getJson(`${base}/${encodeURIComponent(id)}/proxy-info?rate=${encodeURIComponent(key())}`);
    if (info.status !== 200 || !info.body) {
      const error = info.status === 0 ? 'Could not reach the server.' : (info.body && info.body.detail) || 'This clip is not available for editing.';
      set(id, { status: info.status === 0 ? 'building' : 'unavailable', error });
      return;
    }
    const body = info.body;
    if (body.status === 'ready') {
      set(id, {
        status: 'ready',
        frames: body.frames,
        proxyUrl: body.proxy_url,
        filmstrip: { url: body.filmstrip_url, tiles: body.filmstrip_tiles, tileWidth: body.filmstrip_tile_width, tileHeight: body.filmstrip_tile_height },
      });
      return;
    }
    if (body.status === 'failed') {
      set(id, { status: 'failed', error: body.error || 'This clip could not be prepared for editing.' });
      return;
    }
    if (body.status === 'missing') {
      const started = await startBuild(id, false);
      if (started.status === 'ready') return check(id);
      set(id, started.status === 'failed' ? { status: 'failed', error: started.error } : { status: 'building' });
      return;
    }
    set(id, { status: 'building' });
  }

  function schedule() {
    if (timer !== null) return;
    const building = [...states.entries()].filter(([, s]) => s.status === 'building').map(([id]) => id);
    if (!building.length) return;
    timer = setTimeout(async () => {
      timer = null;
      await Promise.all(building.map((id) => check(id)));
      schedule();
    }, POLL_MS);
  }

  /** Make sure each id's proxy is ready or being built. */
  async function ensure(ids) {
    resetIfRateChanged();
    const fresh = ids.filter((id) => id && !states.has(id));
    for (const id of fresh) states.set(id, { status: 'checking' });
    await Promise.all(fresh.map((id) => check(id)));
    schedule();
  }

  async function retry(id) {
    set(id, { status: 'building' });
    const started = await startBuild(id, true);
    if (started.status === 'failed') set(id, { status: 'failed', error: started.error });
    else await check(id);
    schedule();
  }

  function state(id) {
    return states.get(id) || { status: 'unknown' };
  }

  /** The proxy url to play, or null while it is not ready. */
  function resolveSource(id) {
    const s = states.get(id);
    return s && s.status === 'ready' ? s.proxyUrl : null;
  }

  /**
   * Frames in the source at the sequence rate: the proxy's own count once it
   * is ready (the trusted value), else the server's estimate, else one from
   * the item's duration.
   */
  function frames(id) {
    const s = states.get(id);
    if (s && s.status === 'ready' && s.frames) return s.frames;
    const known = serverMedia[id];
    if (known && known.frames) return known.frames;
    const item = items.get(id);
    if (item && item.duration_s) return proxyFrameCount(item.duration_s, rate());
    return null;
  }

  /**
   * Filmstrip layout {url, tiles, tileWidth, tileHeight, frames}. From
   * proxy-info when ready; otherwise computed the way proxy.py computes it
   * from the item's size and duration (the image itself is built on request).
   */
  function filmstrip(id) {
    const s = states.get(id);
    const total = frames(id);
    if (s && s.status === 'ready' && s.filmstrip) return { ...s.filmstrip, frames: total };
    const item = items.get(id) || serverMedia[id];
    if (!item || !item.duration_s || !item.width || !item.height) return null;
    const tiles = Math.max(1, Math.min(60, Math.floor(item.duration_s + 0.5)));
    const tileWidth = Math.max(2, Math.round((TILE_HEIGHT * item.width) / item.height / 2) * 2);
    return { url: `${base}/${encodeURIComponent(id)}/filmstrip`, tiles, tileWidth, tileHeight: TILE_HEIGHT, frames: total };
  }

  /**
   * Peaks (0..1, spread evenly over the whole file) for a sound or video
   * item, or null while they load. The first call starts the request.
   */
  function waveform(id) {
    const known = waveforms.get(id);
    if (Array.isArray(known)) return known;
    if (known === 'loading') return null;
    waveforms.set(id, 'loading');
    getJson(`${base}/${encodeURIComponent(id)}/waveform`).then(({ status, body }) => {
      waveforms.set(id, status === 200 && body && Array.isArray(body.peaks) ? body.peaks : []);
      onChange(id, states.get(id) || { status: 'unknown' });
    });
    return null;
  }

  /** The url that plays a media item's original file (sound in lanes). */
  function fileUrl(id) {
    return `${base}/${encodeURIComponent(id)}`;
  }

  return {
    ensure,
    retry,
    waveform,
    fileUrl,
    state,
    resolveSource,
    frames,
    filmstrip,
    setItems(list) {
      items.clear();
      for (const item of list) items.set(item.id, item);
    },
    setServerMedia(map) {
      serverMedia = map || {};
    },
    item: (id) => items.get(id) || null,
  };
}

/** CSS `url("...")` for a same-origin path, quoted safely. */
export function cssUrl(url) {
  return `url("${String(url).replace(/["\\\n\r]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}")`;
}

/**
 * Paint the first tile of a media item's filmstrip into `box` (a fixed-height
 * thumbnail), keeping the tile's aspect.
 */
export function paintThumb(box, strip, height) {
  box.replaceChildren();
  if (!strip) return;
  const width = Math.round((height * strip.tileWidth) / strip.tileHeight);
  const tile = document.createElement('div');
  tile.className = 'thumb';
  tile.style.width = `${width}px`;
  tile.style.height = `${height}px`;
  tile.style.backgroundImage = cssUrl(strip.url);
  tile.style.backgroundSize = `${strip.tiles * width}px ${height}px`;
  tile.style.backgroundPosition = '0 0';
  box.append(tile);
}

/**
 * Labels for media items from the film's shot list: "S1.2 · description".
 * Several videos of one shot are numbered in the order they were made.
 */
export function buildLabels(project, items) {
  const shots = new Map();
  (project?.scenes || []).forEach((scene, sceneIndex) => {
    (scene.shots || []).forEach((shot, shotIndex) => {
      shots.set(shot.id, { code: `S${sceneIndex + 1}.${shotIndex + 1}`, description: shot.description || '', order: sceneIndex * 1000 + shotIndex });
    });
  });
  const byShot = new Map();
  const sorted = [...items].sort((a, b) => (a.created || 0) - (b.created || 0));
  for (const item of sorted) {
    if (item.kind === 'audio') continue;
    const list = byShot.get(item.shot_id) || [];
    list.push(item.id);
    byShot.set(item.shot_id, list);
  }
  const labels = new Map();
  for (const item of sorted) {
    if (item.kind === 'audio') {
      const name = item.name || 'Sound';
      labels.set(item.id, { code: name, description: '', order: 2e9, short: name, long: name });
      continue;
    }
    const shot = shots.get(item.shot_id);
    const siblings = byShot.get(item.shot_id) || [];
    const version = siblings.length > 1 ? ` v${siblings.indexOf(item.id) + 1}` : '';
    const code = shot ? `${shot.code}${version}` : `Video${version}`;
    const description = shot ? shot.description : item.prompt || item.model || '';
    labels.set(item.id, { code, description, order: shot ? shot.order : 1e9, short: code, long: description ? `${code} · ${description}` : code });
  }
  return {
    get(id) {
      return labels.get(id) || { code: 'Missing', description: '', order: 1e9, short: 'Missing video', long: 'Missing video' };
    },
    order(id) {
      return (labels.get(id) || { order: 1e9 }).order;
    },
  };
}
