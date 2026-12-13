// Keyboard shortcuts: one table that both handles keys and fills the "?"
// popover, so the two cannot disagree.

const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') || /Mac OS/.test(globalThis.navigator?.userAgent || '');
const CMD = MAC ? '⌘' : 'Ctrl+';

/** True while focus is in a form field, where keys belong to the field. */
export function isFormField(target) {
  if (!target || target.nodeType !== 1) return false;
  if (target.isContentEditable) return true;
  return ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName);
}

/**
 * The shortcut table. `match(e)` decides; `run` names an action in the
 * handlers passed to `installKeys`; `keys` and `label` are what "?" shows.
 */
export const SHORTCUTS = [
  { keys: ['Space'], label: 'Play / pause', run: 'toggle', match: (e) => e.code === 'Space' && !mod(e) },
  { keys: ['J', 'K', 'L'], label: 'Play backwards, stop, play forwards (repeat J or L to go faster)', run: null },
  { keys: ['J'], hidden: true, run: 'shuttleBack', match: (e) => plain(e, 'j') },
  { keys: ['K'], hidden: true, run: 'shuttleStop', match: (e) => plain(e, 'k') },
  { keys: ['L'], hidden: true, run: 'shuttleForward', match: (e) => plain(e, 'l') },
  { keys: ['←', '→'], label: 'Previous / next frame', run: null },
  { keys: ['←'], hidden: true, run: 'stepBack', match: (e) => e.key === 'ArrowLeft' && !e.shiftKey && !mod(e) && !e.altKey },
  { keys: ['→'], hidden: true, run: 'stepForward', match: (e) => e.key === 'ArrowRight' && !e.shiftKey && !mod(e) && !e.altKey },
  { keys: ['⇧←', '⇧→'], label: 'Ten frames back / forward', run: null },
  { keys: ['⇧←'], hidden: true, run: 'stepBack10', match: (e) => e.key === 'ArrowLeft' && e.shiftKey && !mod(e) },
  { keys: ['⇧→'], hidden: true, run: 'stepForward10', match: (e) => e.key === 'ArrowRight' && e.shiftKey && !mod(e) },
  { keys: ['↑', '↓'], label: 'Previous / next cut', run: null },
  { keys: ['↑'], hidden: true, run: 'previousCut', match: (e) => e.key === 'ArrowUp' && !mod(e) },
  { keys: ['↓'], hidden: true, run: 'nextCut', match: (e) => e.key === 'ArrowDown' && !mod(e) },
  { keys: ['Home', 'End'], label: 'Start / end of the film', run: null },
  { keys: ['Home'], hidden: true, run: 'home', match: (e) => e.key === 'Home' },
  { keys: ['End'], hidden: true, run: 'end', match: (e) => e.key === 'End' },
  { keys: ['Q'], label: 'Connect the selected sound at the playhead', run: 'connect', match: (e) => plain(e, 'q') },
  { keys: ['W'], label: 'Insert the selected video at the playhead', run: 'insert', match: (e) => plain(e, 'w') },
  { keys: ['E'], label: 'Append the selected video to the end of the storyline', run: 'append', match: (e) => plain(e, 'e') },
  { keys: [`${CMD}F`], label: 'Search media', run: 'search', match: (e) => mod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f' },
  { keys: [`${CMD}B`], label: 'Blade the clip at the playhead', run: 'blade', match: (e) => mod(e) && !e.shiftKey && e.key.toLowerCase() === 'b' },
  { keys: ['Delete'], label: 'Delete the selected clip (the storyline closes up)', run: 'deleteClip', match: (e) => (e.key === 'Delete' || e.key === 'Backspace') && !mod(e) },
  { keys: [`${CMD}Z`], label: 'Undo', run: 'undo', match: (e) => mod(e) && !e.shiftKey && e.key.toLowerCase() === 'z' },
  { keys: [`⇧${CMD}Z`], label: 'Redo', run: 'redo', match: (e) => mod(e) && e.shiftKey && e.key.toLowerCase() === 'z' },
  { keys: ['Y'], label: 'Next take of the selected clip', run: 'cycleTake', match: (e) => plain(e, 'y') },
  { keys: ['S'], label: 'Skimming on / off', run: 'toggleSkim', match: (e) => plain(e, 's') },
  { keys: ['N'], label: 'Snapping on / off', run: 'toggleSnap', match: (e) => plain(e, 'n') },
  { keys: [`${CMD}=`, `${CMD}−`], label: 'Zoom in / out', run: null },
  { keys: [`${CMD}=`], hidden: true, run: 'zoomIn', match: (e) => mod(e) && (e.key === '=' || e.key === '+') },
  { keys: [`${CMD}−`], hidden: true, run: 'zoomOut', match: (e) => mod(e) && (e.key === '-' || e.key === '_') },
  { keys: ['⇧Z'], label: 'Zoom to fit', run: 'zoomFit', match: (e) => e.shiftKey && !mod(e) && e.key.toLowerCase() === 'z' },
  { keys: ['?'], label: 'Show this list', run: 'help', match: (e) => e.key === '?' && !mod(e) },
  { keys: ['Esc'], label: 'Close this list; cancel a drag in progress', run: 'escape', match: (e) => e.key === 'Escape' },
];

/** Shortcuts that apply while a timeline clip has focus (handled by the timeline). */
export const CLIP_SHORTCUTS = [
  { keys: ['←', '→'], label: 'With a clip focused: select the previous / next clip' },
  { keys: ['⌥←', '⌥→'], label: 'Move the focused clip earlier / later' },
  { keys: [',', '.'], label: 'Trim the clip’s end one frame shorter / longer' },
  { keys: ['⇧,', '⇧.'], label: 'Trim the clip’s start one frame earlier / later' },
  { keys: ['Enter'], label: 'Move the playhead to the clip’s start' },
  { keys: ['⌥←', '⌥→'], label: 'With a sound clip focused: nudge it one frame (⇧ for ten)' },
  { keys: ['↑', '↓'], label: 'With a sound clip focused: move it to the lane above / below' },
];

function mod(e) {
  return e.metaKey || e.ctrlKey;
}

function plain(e, key) {
  return !mod(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === key;
}

/** Fill a <dl> with the visible shortcuts. */
export function renderHelp(list) {
  list.replaceChildren();
  for (const entry of [...SHORTCUTS.filter((s) => !s.hidden), ...CLIP_SHORTCUTS]) {
    const dt = document.createElement('dt');
    entry.keys.forEach((key, index) => {
      if (index) dt.append(' ');
      const kbd = document.createElement('kbd');
      kbd.textContent = key;
      dt.append(kbd);
    });
    const dd = document.createElement('dd');
    dd.textContent = entry.label;
    list.append(dt, dd);
  }
}

/**
 * Listen for shortcuts on `target` (the document). `handlers` maps the
 * `run` names above to functions. Keys never fire while typing in a field.
 * Space is taken for play/pause even on a focused button (Enter still
 * activates buttons), so pressing Space after clicking a button never
 * repeats that button.
 */
export function installKeys(target, handlers) {
  function onKeyDown(event) {
    if (event.defaultPrevented || isFormField(event.target)) return;
    if (event.key === 'Escape' && handlers.escape) {
      handlers.escape();
      return;
    }
    for (const shortcut of SHORTCUTS) {
      if (!shortcut.run || !shortcut.match || !shortcut.match(event)) continue;
      const handler = handlers[shortcut.run];
      if (!handler) return;
      event.preventDefault();
      if (event.repeat && !['stepBack', 'stepForward', 'stepBack10', 'stepForward10', 'zoomIn', 'zoomOut'].includes(shortcut.run)) return;
      handler(event);
      return;
    }
  }
  function onKeyUp(event) {
    // A Space keyup on a focused button would click it.
    if (event.code === 'Space' && !isFormField(event.target) && event.target?.tagName === 'BUTTON') event.preventDefault();
  }
  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  return () => {
    target.removeEventListener('keydown', onKeyDown);
    target.removeEventListener('keyup', onKeyUp);
  };
}
