// The timeline: ruler, primary storyline, playhead, skimmer, and the
// pointer and keyboard gestures on them. Drags show a local preview only;
// on drop one command is sent and the timeline is redrawn from whatever
// sequence the server returns.

import {
  boundaryAt,
  boundaryFrame,
  clipIndex,
  duration,
  formatTimecode,
  layout,
  moveIndex,
  pxToBoundary,
  pxToFrame,
  timecodeBase,
  trimRange,
} from './model.js';
import { cssUrl } from './media.js';

const MAX_PX_PER_FRAME = 40;
const MIN_PX_PER_FRAME = 0.005;
const TAIL_PX = 240; // empty room after the last clip
const DRAG_THRESHOLD_PX = 4;

export function createTimeline({ elements, transport, media, labels, getSequence, getSelected, select, edit, onRender = () => {} }) {
  const { scroll, content, ruler, track, marker, skimmer, playhead, empty } = elements;
  let pxPerFrame = 2;
  let fitted = false; // zoom follows the window until the user zooms
  let skimming = true;
  let gesture = null; // the drag in progress
  const nodes = new Map(); // clip id -> element

  // ---- geometry ------------------------------------------------------------------

  const frameX = (frame) => frame * pxPerFrame;

  function contentX(clientX) {
    return clientX - content.getBoundingClientRect().left;
  }

  function fitScale() {
    const sequence = getSequence();
    const total = sequence ? duration(sequence) : 0;
    const width = scroll.clientWidth - 48;
    if (!total || width <= 0) return 2;
    return Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, width / total));
  }

  function setScale(next, anchorFrame) {
    const clamped = Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, next));
    const anchor = anchorFrame ?? transport.playhead;
    const screenX = frameX(anchor) - scroll.scrollLeft;
    pxPerFrame = clamped;
    render();
    scroll.scrollLeft = Math.max(0, frameX(anchor) - screenX);
    drawRuler();
  }

  // ---- ruler -----------------------------------------------------------------------

  // Tick spacing in frames: the smallest "nice" step at least ~70 px apart.
  function tickStep(rate) {
    const base = timecodeBase(rate);
    const steps = [1, 2, 5, 10, base / 2, base, base * 2, base * 5, base * 10, base * 15, base * 30, base * 60, base * 120, base * 300, base * 600, base * 1800, base * 3600]
      .filter((n) => Number.isInteger(n) && n > 0)
      .sort((a, b) => a - b);
    return steps.find((n) => n * pxPerFrame >= 70) || steps[steps.length - 1];
  }

  function drawRuler() {
    const sequence = getSequence();
    const width = scroll.clientWidth;
    const height = ruler.clientHeight || 28;
    const ratio = window.devicePixelRatio || 1;
    if (ruler.width !== Math.round(width * ratio) || ruler.height !== Math.round(height * ratio)) {
      ruler.width = Math.round(width * ratio);
      ruler.height = Math.round(height * ratio);
      ruler.style.width = `${width}px`;
    }
    const ctx = ruler.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!sequence) return;
    const rate = sequence.rate;
    const step = tickStep(rate);
    const minor = Math.max(1, step / 5);
    const left = scroll.scrollLeft;
    const first = Math.max(0, Math.floor(left / pxPerFrame / minor) * minor);
    const last = (left + width) / pxPerFrame;
    const theme = getComputedStyle(document.documentElement);
    const ink = name => theme.getPropertyValue(name).trim();
    ctx.font = '11px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'top';
    const total = duration(sequence);
    for (let frame = first; frame <= last; frame += minor) {
      const x = Math.round(frame * pxPerFrame - left) + 0.5;
      const major = frame % step === 0;
      ctx.strokeStyle = frame <= total ? (major ? ink('--ruler-major') : ink('--ruler-minor')) : ink('--ruler-off');
      ctx.beginPath();
      ctx.moveTo(x, major ? height - 12 : height - 6);
      ctx.lineTo(x, height);
      ctx.stroke();
      if (major) {
        ctx.fillStyle = frame <= total ? ink('--ruler-text') : ink('--ruler-minor');
        ctx.fillText(formatTimecode(frame, rate), x + 3, 4);
      }
    }
  }

  // ---- clips -----------------------------------------------------------------------

  // Fill a clip with filmstrip tiles at their own aspect, each showing the
  // tile nearest the source frame under its left edge.
  function fillStrip(strip, take, length, width) {
    const info = media.filmstrip(take.media_id);
    const height = track.clientHeight || 76;
    const wanted = info ? `${info.url}|${take.source_in}|${length}|${Math.round(width)}|${height}|${info.tiles}|${info.frames}` : 'none';
    if (strip.dataset.key === wanted) return;
    strip.dataset.key = wanted;
    strip.replaceChildren();
    if (!info) return;
    const tileWidth = (height * info.tileWidth) / info.tileHeight;
    const total = info.frames || length;
    const count = Math.min(400, Math.ceil(width / tileWidth));
    const sheetWidth = info.tiles * tileWidth;
    for (let k = 0; k < count; k++) {
      const x = k * tileWidth;
      const frame = take.source_in + Math.min(length - 1, Math.floor(x / pxPerFrame));
      const tileIndex = Math.min(info.tiles - 1, Math.max(0, Math.floor((frame / total) * info.tiles)));
      const tile = document.createElement('div');
      tile.className = 'clip-tile';
      tile.style.left = `${x}px`;
      tile.style.width = `${Math.ceil(tileWidth)}px`;
      tile.style.backgroundImage = cssUrl(info.url);
      tile.style.backgroundSize = `${sheetWidth}px ${height}px`;
      tile.style.backgroundPosition = `${-tileIndex * tileWidth}px 0`;
      strip.append(tile);
    }
  }

  function clipNode(id) {
    let node = nodes.get(id);
    if (node) return node;
    node = document.createElement('div');
    node.className = 'clip';
    node.id = `clip-${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    node.setAttribute('role', 'option');
    node.dataset.clipId = id;
    const strip = document.createElement('div');
    strip.className = 'clip-strip';
    const label = document.createElement('div');
    label.className = 'clip-label';
    const name = document.createElement('span');
    name.className = 'clip-name';
    const flags = document.createElement('span');
    flags.className = 'clip-flags';
    const takes = document.createElement('span');
    takes.className = 'clip-takes';
    const scene = document.createElement('span');
    scene.className = 'clip-scene';
    label.append(scene, takes, name, flags);
    const transition = document.createElement('div');
    transition.className = 'clip-transition';
    const handleIn = document.createElement('div');
    handleIn.className = 'clip-handle in';
    handleIn.dataset.edge = 'in';
    const handleOut = document.createElement('div');
    handleOut.className = 'clip-handle out';
    handleOut.dataset.edge = 'out';
    const readout = document.createElement('div');
    readout.className = 'clip-readout';
    readout.hidden = true;
    node.append(strip, transition, label, handleIn, handleOut, readout);
    node.addEventListener('keydown', onClipKey);
    node.addEventListener('focus', () => {
      if (getSelected() !== id) select(id);
    });
    nodes.set(id, node);
    track.append(node);
    return node;
  }

  function place(node, item) {
    node.style.left = `${frameX(item.start)}px`;
    node.style.width = `${Math.max(2, frameX(item.length))}px`;
    node.classList.toggle('narrow', frameX(item.length) < 36);
  }

  function describe(item, sequence) {
    const label = labels().get(item.take.media_id);
    const seconds = (item.length * sequence.rate.den) / sequence.rate.num;
    const parts = [`Clip ${item.index + 1} of ${sequence.primary.length}`, label.long, `${seconds.toFixed(2)} seconds`];
    if (item.clip.takes.length > 1) parts.push(`${item.clip.takes.length} takes`);
    if (item.clip.scene) parts.push(`starts scene ${item.clip.scene}`);
    if (item.clip.transition && item.clip.transition !== 'cut') parts.push(item.clip.transition === 'fade' ? 'fades in through black' : 'dissolves in');
    if (item.clip.mute) parts.push('muted');
    else if (item.clip.gain_db) parts.push(`${item.clip.gain_db > 0 ? '+' : ''}${item.clip.gain_db} dB`);
    return parts.join(', ');
  }

  function render(overrides = {}) {
    const sequence = getSequence();
    if (!sequence) return;
    if (fitted) pxPerFrame = fitScale();
    const items = layout(sequence, overrides);
    const total = items.length ? items[items.length - 1].end : 0;
    content.style.width = `${Math.max(scroll.clientWidth, frameX(total) + TAIL_PX)}px`;
    const selected = getSelected();
    const seen = new Set();
    const focusedId = document.activeElement?.dataset?.clipId;
    for (const item of items) {
      seen.add(item.id);
      const node = clipNode(item.id);
      place(node, item);
      const strip = node.querySelector('.clip-strip');
      fillStrip(strip, item.take, item.length, frameX(item.length));
      const label = labels().get(item.take.media_id);
      node.querySelector('.clip-name').textContent = label.short;
      const takes = node.querySelector('.clip-takes');
      takes.hidden = item.clip.takes.length < 2;
      takes.textContent = `${item.clip.takes.length} takes`;
      node.querySelector('.clip-flags').textContent = item.clip.mute ? 'muted' : item.clip.gain_db ? `${item.clip.gain_db > 0 ? '+' : ''}${item.clip.gain_db} dB` : '';
      node.classList.toggle('is-muted', Boolean(item.clip.mute));
      const scene = node.querySelector('.clip-scene');
      scene.hidden = !item.clip.scene;
      scene.textContent = item.clip.scene || '';
      node.classList.toggle('starts-scene', Boolean(item.clip.scene));
      const kind = item.clip.transition || 'cut';
      const transition = node.querySelector('.clip-transition');
      transition.hidden = kind === 'cut';
      transition.dataset.kind = kind;
      transition.style.width = `${Math.max(6, frameX(Math.min(item.clip.transition_frames || 0, item.length)))}px`;
      transition.title = kind === 'cut' ? '' : `${kind === 'fade' ? 'Fade through black' : 'Dissolve'} · ${formatTimecode(item.clip.transition_frames, sequence.rate)}`;
      node.setAttribute('aria-label', describe(item, sequence));
      node.title = `${label.long}\n${formatTimecode(item.length, sequence.rate)}`;
    }
    for (const [id, node] of nodes) {
      if (!seen.has(id)) {
        node.remove();
        nodes.delete(id);
      }
    }
    // Keep DOM order = storyline order, for screen readers and tabbing. Only
    // reorder when it differs: moving a node drops its pointer capture.
    const order = items.map((item) => nodes.get(item.id));
    if (order.some((node, i) => track.children[i] !== node)) for (const node of order) track.append(node);
    updateSelection(selected);
    if (focusedId && nodes.has(focusedId)) nodes.get(focusedId).focus({ preventScroll: true });
    empty.hidden = items.length > 0;
    drawRuler();
    movePlayhead();
    onRender();
  }

  function updateSelection(selected = getSelected()) {
    const sequence = getSequence();
    const ids = sequence ? sequence.primary.map((c) => c.id) : [];
    const focusable = selected && nodes.has(selected) ? selected : ids[0];
    for (const [id, node] of nodes) {
      node.setAttribute('aria-selected', id === selected ? 'true' : 'false');
      node.tabIndex = id === focusable ? 0 : -1;
    }
    if (selected && nodes.has(selected)) track.setAttribute('aria-activedescendant', nodes.get(selected).id);
    else track.removeAttribute('aria-activedescendant');
  }

  // ---- playhead & skimmer ----------------------------------------------------------

  let playheadFrame = 0;
  let rafPending = false;

  function movePlayhead() {
    playhead.style.transform = `translateX(${frameX(playheadFrame)}px)`;
  }

  transport.on('playhead', (frame) => {
    playheadFrame = frame;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      movePlayhead();
      if (transport.playing && !gesture) keepVisible(playheadFrame);
    });
  });

  function keepVisible(frame) {
    const x = frameX(frame);
    const left = scroll.scrollLeft;
    const width = scroll.clientWidth;
    if (x < left || x > left + width - 24) scroll.scrollLeft = Math.max(0, x - width * 0.1);
  }

  function showSkimmer(frame) {
    skimmer.hidden = false;
    skimmer.style.transform = `translateX(${frameX(frame)}px)`;
  }

  function hideSkim() {
    skimmer.hidden = true;
    transport.endPreview();
  }

  // ---- pointer gestures ----------------------------------------------------------------

  function frameAtPointer(event) {
    return pxToFrame(contentX(event.clientX), pxPerFrame);
  }

  ruler.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    ruler.setPointerCapture(event.pointerId);
    transport.pause();
    hideSkim();
    gesture = { kind: 'scrub' };
    transport.seek(frameAtPointer(event));
  });
  ruler.addEventListener('pointermove', (event) => {
    if (gesture?.kind !== 'scrub') return;
    transport.seek(frameAtPointer(event));
  });
  const endScrub = () => {
    if (gesture?.kind === 'scrub') gesture = null;
  };
  ruler.addEventListener('pointerup', endScrub);
  ruler.addEventListener('pointercancel', endScrub);

  scroll.addEventListener('pointermove', (event) => {
    if (gesture) {
      onDragMove(event);
      return;
    }
    if (!skimming || event.buttons !== 0 || event.pointerType === 'touch') return;
    const sequence = getSequence();
    const frame = frameAtPointer(event);
    if (!sequence || frame < 0 || frame >= duration(sequence)) {
      hideSkim();
      return;
    }
    showSkimmer(frame);
    transport.preview(frame);
  });
  scroll.addEventListener('pointerleave', () => {
    if (!gesture) hideSkim();
  });
  scroll.addEventListener('scroll', drawRuler);

  track.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const node = event.target.closest('.clip');
    if (!node) {
      select(null);
      return;
    }
    const sequence = getSequence();
    const id = node.dataset.clipId;
    const index = clipIndex(sequence, id);
    if (index < 0) return;
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    hideSkim();
    transport.pause();
    const clip = sequence.primary[index];
    const take = clip.takes[clip.active];
    const handle = event.target.closest('.clip-handle');
    const edge = handle ? handle.dataset.edge : null;
    gesture = {
      kind: edge ? 'trim' : 'press',
      id,
      index,
      node,
      edge,
      take,
      startX: event.clientX,
      sourceFrames: media.frames(take.media_id),
      range: { source_in: take.source_in, source_out: take.source_out },
      boundary: null,
    };
    select(id);
    node.focus({ preventScroll: true });
    if (edge) {
      node.classList.add('is-trimming');
      handle.classList.add('is-active');
      onDragMove(event);
    }
  });

  function onDragMove(event) {
    if (!gesture || gesture.kind === 'scrub') return;
    const sequence = getSequence();
    const dx = event.clientX - gesture.startX;
    if (gesture.kind === 'press' && Math.abs(dx) >= DRAG_THRESHOLD_PX) {
      gesture.kind = 'move';
      gesture.node.classList.add('is-dragging');
    }
    if (gesture.kind === 'move') {
      gesture.node.style.transform = `translateX(${dx}px)`;
      gesture.boundary = boundaryAt(sequence, frameAtPointer(event));
      marker.hidden = false;
      marker.style.transform = `translateX(${frameX(boundaryFrame(sequence, gesture.boundary)) - 1}px)`;
      return;
    }
    if (gesture.kind === 'trim') {
      const delta = pxToBoundary(dx, pxPerFrame);
      const range = trimRange(gesture.take, gesture.edge, delta, gesture.sourceFrames);
      gesture.range = range;
      render({ [gesture.id]: range });
      const length = range.source_out - range.source_in;
      const change = length - (gesture.take.source_out - gesture.take.source_in);
      const readout = gesture.node.querySelector('.clip-readout');
      readout.hidden = false;
      readout.textContent = `${change > 0 ? '+' : ''}${change}f · ${formatTimecode(length, sequence.rate)}`;
      // Show the frame at the edge being trimmed.
      transport.previewMedia(gesture.take.media_id, gesture.edge === 'in' ? range.source_in : range.source_out - 1);
    }
  }

  function finishDrag(cancelled) {
    if (!gesture || gesture.kind === 'scrub') return;
    const done = gesture;
    gesture = null;
    done.node.classList.remove('is-dragging', 'is-trimming');
    done.node.style.transform = '';
    done.node.querySelectorAll('.clip-handle').forEach((h) => h.classList.remove('is-active'));
    done.node.querySelector('.clip-readout').hidden = true;
    marker.hidden = true;
    transport.endPreview();
    if (cancelled) {
      render();
      return;
    }
    if (done.kind === 'move' && done.boundary !== null) {
      const index = moveIndex(done.index, done.boundary);
      if (index !== null) edit([{ op: 'move_clip', clip_id: done.id, index }], 'Move clip').then(() => render());
      return;
    }
    if (done.kind === 'trim') {
      const { source_in, source_out } = done.range;
      if (source_in !== done.take.source_in || source_out !== done.take.source_out) {
        edit([{ op: 'trim_clip', clip_id: done.id, source_in, source_out }], 'Trim clip').then(() => render());
      } else {
        render();
      }
    }
  }

  track.addEventListener('pointerup', () => finishDrag(false));
  track.addEventListener('pointercancel', () => finishDrag(true));
  // pointerup comes first and ends the gesture; losing capture before it
  // (the window lost focus, say) cancels the drag rather than committing it.
  track.addEventListener('lostpointercapture', () => finishDrag(true));

  // ---- keyboard on a focused clip ----------------------------------------------------------

  function onClipKey(event) {
    const sequence = getSequence();
    const id = event.currentTarget.dataset.clipId;
    const index = clipIndex(sequence, id);
    if (index < 0 || event.metaKey || event.ctrlKey) return;
    const clip = sequence.primary[index];
    const take = clip.takes[clip.active];
    let handled = true;
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.altKey) {
      const target = index + (event.key === 'ArrowLeft' ? -1 : 1);
      if (target >= 0 && target < sequence.primary.length) edit([{ op: 'move_clip', clip_id: id, index: target }], 'Move clip');
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey) {
      const target = sequence.primary[index + (event.key === 'ArrowLeft' ? -1 : 1)];
      if (target) {
        select(target.id);
        nodes.get(target.id)?.focus();
        const item = layout(sequence)[clipIndex(sequence, target.id)];
        keepVisible(item.start);
      }
    } else if (event.code === 'Comma' || event.code === 'Period') {
      const delta = event.code === 'Comma' ? -1 : 1;
      const range = trimRange(take, event.shiftKey ? 'in' : 'out', delta, media.frames(take.media_id));
      if (range.source_in !== take.source_in || range.source_out !== take.source_out) {
        edit([{ op: 'trim_clip', clip_id: id, ...range }], 'Trim clip');
      }
    } else if (event.key === 'Enter') {
      transport.seek(layout(sequence)[index].start);
    } else {
      handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  new ResizeObserver(() => {
    if (fitted) render();
    else drawRuler();
  }).observe(scroll);

  return {
    render,
    get scale() {
      return pxPerFrame;
    },
    updateSelection: () => updateSelection(),
    zoomIn: () => {
      fitted = false;
      setScale(pxPerFrame * 1.5);
    },
    zoomOut: () => {
      fitted = false;
      setScale(pxPerFrame / 1.5);
    },
    zoomFit: () => {
      fitted = true;
      setScale(fitScale(), 0);
      scroll.scrollLeft = 0;
    },
    setSkimming(on) {
      skimming = on;
      if (!on) hideSkim();
    },
    get skimming() {
      return skimming;
    },
    focusSelected() {
      const id = getSelected();
      if (id && nodes.has(id)) nodes.get(id).focus();
    },
    cancelGesture() {
      finishDrag(true);
    },
  };
}
