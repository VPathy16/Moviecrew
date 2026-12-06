// The media browser: the film's finished videos, one selectable at a time,
// and the three ways to put the selected one into the cut.

import { formatSeconds } from './model.js';
import { paintThumb } from './media.js';

export function createBrowser({ elements, media, labels, actions, canAddTake }) {
  const { list, empty, append, insert, addTake } = elements;
  let items = [];
  let selected = null;

  function render() {
    list.replaceChildren();
    const sorted = [...items].sort((a, b) => labels().order(a.id) - labels().order(b.id) || (a.created || 0) - (b.created || 0));
    if (selected && !sorted.some((item) => item.id === selected)) selected = null;
    if (!selected && sorted.length) selected = sorted[0].id;
    for (const item of sorted) {
      const label = labels().get(item.id);
      const li = document.createElement('li');
      li.className = 'browser-item';
      li.setAttribute('role', 'option');
      li.dataset.id = item.id;
      li.setAttribute('aria-selected', item.id === selected ? 'true' : 'false');
      li.tabIndex = item.id === selected ? 0 : -1;
      const box = document.createElement('div');
      box.className = 'thumb-box';
      paintThumb(box, media.filmstrip(item.id), 45);
      const meta = document.createElement('div');
      meta.className = 'browser-meta';
      const name = document.createElement('span');
      name.className = 'browser-name';
      name.textContent = label.long;
      const detail = document.createElement('span');
      detail.className = 'browser-detail';
      const size = item.width && item.height ? ` · ${item.width}×${item.height}` : '';
      detail.textContent = `${formatSeconds(item.duration_s)}${size}`;
      meta.append(name, detail);
      li.append(box, meta);
      li.title = label.long;
      li.addEventListener('click', () => choose(item.id, false));
      li.addEventListener('keydown', onKey);
      list.append(li);
    }
    empty.hidden = sorted.length > 0;
    list.hidden = sorted.length === 0;
    updateButtons();
  }

  function choose(id, focus) {
    selected = id;
    for (const li of list.children) {
      const on = li.dataset.id === id;
      li.setAttribute('aria-selected', on ? 'true' : 'false');
      li.tabIndex = on ? 0 : -1;
      if (on && focus) li.focus();
    }
    updateButtons();
  }

  function onKey(event) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const children = [...list.children];
    const index = children.indexOf(event.currentTarget);
    const next = children[index + (event.key === 'ArrowUp' ? -1 : 1)];
    if (next) choose(next.dataset.id, true);
    event.preventDefault();
    event.stopPropagation();
  }

  function updateButtons() {
    const none = !selected;
    append.disabled = none;
    insert.disabled = none;
    addTake.disabled = none || !canAddTake();
  }

  append.addEventListener('click', () => selected && actions.append(selected));
  insert.addEventListener('click', () => selected && actions.insert(selected));
  addTake.addEventListener('click', () => selected && actions.addTake(selected));

  return {
    setItems(next, emptyText) {
      items = next;
      empty.textContent = emptyText;
      render();
    },
    render,
    updateButtons,
    get selected() {
      return selected;
    },
  };
}
