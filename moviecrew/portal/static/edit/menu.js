// The right-click menu for a clip on the timeline. The markup lives in
// index.html; this fills in the clip's details, shows the menu at the pointer
// and runs the same actions the toolbar and the keyboard run.
import { SHORTCUTS } from './keys.js';
import { AI_TOOLS } from './ai.js';

const keysFor = (run) => SHORTCUTS.find((s) => s.run === run)?.keys?.[0] ?? '';

export function createClipMenu({ track, getClip, describe, select, actions }) {
  const menu = document.getElementById('clip-menu');
  const rows = {
    blade: document.getElementById('menu-blade'),
    take: document.getElementById('menu-take'),
    mute: document.getElementById('menu-mute'),
    delete: document.getElementById('menu-delete'),
  };
  const hints = { blade: keysFor('blade'), take: keysFor('cycleTake'), delete: keysFor('deleteClip') };
  for (const [name, key] of Object.entries(hints)) {
    const kbd = rows[name].querySelector('kbd');
    kbd.textContent = key;
    kbd.hidden = !key;
  }
  const aiRows = Object.fromEntries(AI_TOOLS.map((tool) => [tool, document.getElementById(`menu-${tool}`)]));
  const frameRow = document.getElementById('menu-frame-character');
  const layerRows = Object.fromEntries(['relight', 'prompt_edit'].map((kind) => [kind, document.getElementById(`menu-layer-${kind}`)]));
  let opener = null;

  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    if (restoreFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }

  function open(node, x, y, id = node.dataset.clipId) {
    const clip = getClip(id);
    if (!clip) return;
    select(id);
    opener = node;
    const { name, detail } = describe(clip);
    document.getElementById('clip-menu-name').textContent = name;
    document.getElementById('clip-menu-detail').textContent = detail;
    const takes = clip.takes.length;
    rows.take.disabled = takes < 2;
    rows.take.querySelector('small').textContent = takes < 2 ? 'This clip has one take' : `Take ${((clip.active + 1) % takes) + 1} of ${takes}`;
    rows.mute.querySelector('strong').textContent = clip.mute ? 'Unmute' : 'Mute';
    rows.mute.querySelector('small').textContent = clip.mute ? 'Bring its sound back' : 'Silence this clip';
    rows.blade.onclick = () => { close(true); actions.blade(); };
    rows.take.onclick = () => { close(true); actions.cycleTake(); };
    rows.mute.onclick = () => { close(true); actions.setMute(id, !clip.mute); };
    rows.delete.onclick = () => { close(true); actions.deleteClip(); };
    for (const [tool, row] of Object.entries(aiRows)) row.onclick = () => { close(); actions.ai(tool, id); };
    frameRow.onclick = () => { close(); actions.frameCharacter(id); };
    for (const [kind, row] of Object.entries(layerRows)) row.onclick = () => { close(); actions.layer(kind, id); };
    const last = !actions.hasNext(id);
    aiRows.connect.disabled = last;
    aiRows.connect.querySelector('small').textContent = last ? 'This is the last clip' : 'Generate a bridge between the two';
    menu.hidden = false;
    menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
    menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  track.addEventListener('contextmenu', (event) => {
    const node = event.target.closest('.clip');
    if (!node) return;
    event.preventDefault();
    open(node, event.clientX, event.clientY);
  });
  // The menu key, or Shift+F10, opens it for the focused clip.
  track.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const node = event.target.closest('.clip');
    if (!node) return;
    event.preventDefault();
    const box = node.getBoundingClientRect();
    open(node, box.left + 24, box.top + 24);
  });
  menu.addEventListener('keydown', (event) => {
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    const at = items.indexOf(document.activeElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target)) close();
  }, true);
  window.addEventListener('blur', () => close());
  window.addEventListener('resize', () => close());
  // The toolbar's "Make more" button opens the same menu for the selected clip.
  function openFor(id, anchor) {
    const box = anchor.getBoundingClientRect();
    open(anchor, box.left, box.bottom + 6, id);
  }
  return { close, openFor };
}
