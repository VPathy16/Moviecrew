// The media browser: the film's finished videos and its sound files, in two
// tabs with a search box. One item is selected at a time; the buttons (and
// Q, W, E) put it into the cut, and any item can be dragged onto the
// timeline. Sound files are imported here.

import { formatSeconds } from './model.js';
import { paintThumb } from './media.js';
import { MEDIA_TYPES } from './timeline.js';

/** Items of `kind` whose label or details contain every word of `query`. */
export function filterItems(items, kind, query, labels) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if ((item.kind === 'audio' ? 'audio' : 'video') !== kind) return false;
    if (!words.length) return true;
    const text = `${labels.get(item.id).long} ${item.model || ''} ${item.prompt || ''} ${item.name || ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function createBrowser({ elements, media, labels, actions, canAddTake }) {
  const { list, empty, append, insert, connect, addTake, tabs, search, importInput, importButton } = elements;
  let items = [];
  let kind = 'video';
  let selected = { video: null, audio: null };
  const emptyText = { video: '', audio: 'No sound files yet. Use Import sound to add music, dialogue or effects.' };

  function visible() {
    const filtered = filterItems(items, kind, search.value, labels());
    return filtered.sort((a, b) => labels().order(a.id) - labels().order(b.id) || (a.created || 0) - (b.created || 0));
  }

  function render() {
    list.replaceChildren();
    const sorted = visible();
    if (selected[kind] && !sorted.some((item) => item.id === selected[kind])) selected[kind] = null;
    if (!selected[kind] && sorted.length) selected[kind] = sorted[0].id;
    for (const item of sorted) {
      const label = labels().get(item.id);
      const li = document.createElement('li');
      li.className = `browser-item${item.kind === 'audio' ? ' is-audio' : ''}`;
      li.setAttribute('role', 'option');
      li.dataset.id = item.id;
      li.setAttribute('aria-selected', item.id === selected[kind] ? 'true' : 'false');
      li.tabIndex = item.id === selected[kind] ? 0 : -1;
      li.draggable = true;
      const box = document.createElement('div');
      box.className = 'thumb-box';
      if (item.kind === 'audio') paintWave(box, media.waveform(item.id));
      else paintThumb(box, media.filmstrip(item.id), 45);
      const meta = document.createElement('div');
      meta.className = 'browser-meta';
      const name = document.createElement('span');
      name.className = 'browser-name';
      name.textContent = label.long;
      const detail = document.createElement('span');
      detail.className = 'browser-detail';
      const size = item.width && item.height ? ` · ${item.width}×${item.height}` : '';
      const sound = item.kind === 'audio' && item.channels ? ` · ${item.channels === 1 ? 'mono' : item.channels === 2 ? 'stereo' : `${item.channels} ch`}` : '';
      detail.textContent = `${formatSeconds(item.duration_s)}${size}${sound}`;
      meta.append(name, detail);
      li.append(box, meta);
      li.title = `${label.long}\nDrag onto the timeline, or use the buttons below.`;
      li.addEventListener('click', () => choose(item.id, false));
      li.addEventListener('dblclick', () => (item.kind === 'audio' ? actions.connect(item.id) : actions.append(item.id)));
      li.addEventListener('keydown', onKey);
      li.addEventListener('dragstart', (event) => {
        choose(item.id, false);
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData(MEDIA_TYPES[item.kind === 'audio' ? 'audio' : 'video'], item.id);
        event.dataTransfer.setData('text/plain', label.long);
      });
      list.append(li);
    }
    const anyOfKind = items.some((item) => (item.kind === 'audio' ? 'audio' : 'video') === kind);
    empty.textContent = anyOfKind ? 'Nothing matches the search.' : emptyText[kind];
    empty.hidden = sorted.length > 0;
    list.hidden = sorted.length === 0;
    for (const tab of tabs) {
      const on = tab.dataset.kind === kind;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
    }
    list.setAttribute('aria-label', kind === 'audio' ? 'Sound files' : 'Finished videos');
    updateButtons();
  }

  // A sound file's thumbnail: its waveform, drawn as bars.
  function paintWave(box, peaks) {
    box.replaceChildren();
    box.classList.add('is-wave');
    if (!peaks || !peaks.length) return;
    const bars = document.createElement('div');
    bars.className = 'wave-thumb';
    const count = 28;
    for (let k = 0; k < count; k++) {
      const value = peaks[Math.floor((k / count) * peaks.length)] || 0;
      const bar = document.createElement('i');
      bar.style.height = `${Math.max(6, Math.round(value * 100))}%`;
      bars.append(bar);
    }
    box.append(bars);
  }

  function choose(id, focus) {
    selected[kind] = id;
    for (const li of list.children) {
      const on = li.dataset.id === id;
      li.setAttribute('aria-selected', on ? 'true' : 'false');
      li.tabIndex = on ? 0 : -1;
      if (on && focus) li.focus();
    }
    updateButtons();
  }

  function setKind(next, focus = false) {
    if (next === kind) return;
    kind = next;
    render();
    if (focus) tabs.find((tab) => tab.dataset.kind === kind)?.focus();
  }

  function onKey(event) {
    if (event.key === 'Enter') {
      const id = event.currentTarget.dataset.id;
      if (kind === 'audio') actions.connect(id);
      else actions.append(id);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const children = [...list.children];
    const index = children.indexOf(event.currentTarget);
    const next = children[index + (event.key === 'ArrowUp' ? -1 : 1)];
    if (next) choose(next.dataset.id, true);
    event.preventDefault();
    event.stopPropagation();
  }

  function current() {
    return selected[kind];
  }

  function updateButtons() {
    const none = !current();
    const audio = kind === 'audio';
    connect.disabled = none || !audio;
    connect.title = audio ? 'Connect the sound to the clip under the playhead (Q)' : 'Choose the Sound tab to connect music, dialogue or effects';
    append.disabled = none || audio;
    insert.disabled = none || audio;
    addTake.disabled = none || audio || !canAddTake();
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => setKind(tab.dataset.kind));
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        setKind(kind === 'video' ? 'audio' : 'video', true);
        event.preventDefault();
        event.stopPropagation();
      }
    });
  }
  search.addEventListener('input', render);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && search.value) {
      search.value = '';
      render();
      event.stopPropagation();
    }
  });
  connect.addEventListener('click', () => current() && actions.connect(current()));
  append.addEventListener('click', () => current() && actions.append(current()));
  insert.addEventListener('click', () => current() && actions.insert(current()));
  addTake.addEventListener('click', () => current() && actions.addTake(current()));
  importButton.addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', async () => {
    const files = [...importInput.files];
    importInput.value = '';
    for (const file of files) {
      const item = await actions.importSound(file);
      if (item) {
        setKind('audio');
        choose(item.id, false);
      }
    }
  });

  return {
    setItems(next, videoEmptyText) {
      items = next;
      emptyText.video = videoEmptyText;
      render();
    },
    render,
    updateButtons,
    showKind: setKind,
    focusSearch() {
      search.focus();
      search.select();
    },
    /** The selected item of the visible tab: {id, kind} or null. */
    get selected() {
      const id = current();
      return id ? { id, kind } : null;
    },
    /** The selected item of a given kind, whichever tab is showing. */
    selectedOf(which) {
      return selected[which];
    },
  };
}
