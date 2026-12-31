'use strict';

// Vanilla front end: one fetch for the whole settings tree, one POST per change.
// No framework, no build step.
const state = { data: null, section: null, filter: '', theme: null, themes: [] };

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
};

function toast(message, ok = true) {
  const box = document.getElementById('toast');
  box.textContent = message;
  box.className = `toast show ${ok ? 'ok' : 'bad'}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    box.className = 'toast';
  }, 4000);
}

// The theme is a data attribute on <html>, so every rule in style.css switches
// at once and nothing is left half-painted.
function applyTheme(id) {
  state.theme = id;
  document.documentElement.dataset.theme = id;
  const select = document.getElementById('theme');
  if (select && select.value !== id) select.value = id;
}

function fillThemePicker() {
  const select = document.getElementById('theme');
  select.replaceChildren(
    ...state.themes.map((theme) => {
      const option = el('option', { value: theme.id, text: theme.name });
      option.title = theme.description || '';
      return option;
    }),
  );
  select.value = state.theme;
  select.addEventListener('change', async () => {
    const wanted = select.value;
    const previous = state.theme;
    applyTheme(wanted);
    try {
      const response = await fetch('/api/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: wanted }),
      });
      const body = await response.json();
      if (!response.ok || !body.ok) throw new Error(body.error || 'Could not save the theme.');
      applyTheme(body.theme);
      toast(`Theme: ${body.name || wanted}`);
    } catch (err) {
      applyTheme(previous);
      toast(err.message, false);
    }
  });
}

function display(entry) {
  const value = entry.value;
  if (value === null || value === undefined || value === '') return 'not set';
  if (entry.kind === 'bool') return value ? 'on' : 'off';
  if (entry.kind === 'channel') return `#${value}`;
  if (entry.kind === 'role') return `@${value}`;
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'empty';
  return String(value);
}

function inputFor(entry) {
  if (entry.kind === 'bool') {
    const input = el('input', { type: 'checkbox', class: 'toggle' });
    input.checked = Boolean(entry.value);
    return input;
  }
  if (entry.kind === 'channelList' || entry.kind === 'userList' || entry.kind === 'textList') {
    const list = Array.isArray(entry.value) ? entry.value : [];
    const area = el('textarea', { rows: '2' });
    area.value = list.join(entry.kind === 'textList' ? '\n' : ', ');
    return area;
  }
  const input = el('input', { type: entry.kind === 'number' ? 'number' : 'text' });
  input.value = entry.value === null || entry.value === undefined ? '' : String(entry.value);
  if (entry.kind === 'number') {
    if (entry.min !== null) input.min = String(entry.min);
    if (entry.max !== null) input.max = String(entry.max);
  }
  return input;
}

function valueOf(entry, input) {
  if (entry.kind === 'bool') return input.checked;
  if (entry.kind === 'number') return Number(input.value);
  return input.value;
}

function rowFor(entry) {
  const badges = [];
  if (entry.overridden) badges.push(el('span', { class: 'badge custom', text: 'changed from .dash' }));
  if (!entry.editable) badges.push(el('span', { class: 'badge remote', text: 'Discord only' }));

  const label = el('div', {}, [
    el('div', { class: 'label', text: entry.label }, badges),
    el('div', {
      class: 'meta',
      text: entry.editable ? entry.key : `${entry.key} · set this one in Discord with .dash`,
    }),
  ]);

  const input = inputFor(entry);
  input.disabled = !entry.editable;
  const value = el('div', { class: 'value' }, [input]);

  if (!entry.editable) return el('div', { class: 'row readonly' }, [label, value]);

  const save = el('button', { class: 'primary', text: 'Save' });
  save.addEventListener('click', async () => {
    save.disabled = true;
    save.textContent = 'Saving…';
    try {
      const response = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: entry.key, value: valueOf(entry, input) }),
      });
      const body = await response.json();
      if (!response.ok || !body.ok) throw new Error(body.error || 'Could not save.');
      entry.value = body.value;
      save.textContent = 'Saved';
      save.classList.add('saved');
      toast(`${entry.label} saved: ${display(entry)}`, true);
      setTimeout(() => {
        save.textContent = 'Save';
        save.classList.remove('saved');
        save.disabled = false;
      }, 1600);
    } catch (err) {
      save.textContent = 'Save';
      save.disabled = false;
      toast(err.message, false);
    }
  });

  return el('div', { class: 'row' }, [label, value, save]);
}

function render() {
  const data = state.data;
  if (!data) return;
  // Name and id are separate nodes: a phone drops the id instead of overflowing.
  document
    .getElementById('who')
    .replaceChildren(
      el('bdi', { class: 'who-name', text: data.user.name }),
      el('span', { class: 'who-id', text: `(${data.user.id})` }),
    );

  const nav = document.getElementById('sections');
  nav.replaceChildren(
    ...data.sections.map((section) =>
      el(
        'button',
        {
          class: section.id === state.section ? 'active' : '',
          onClick: () => {
            state.section = section.id;
            render();
          },
        },
        [el('span', { text: section.title }), el('span', { class: 'count', text: String(section.entries.length) })],
      ),
    ),
  );

  const section = data.sections.find((item) => item.id === state.section) || data.sections[0];
  document.getElementById('title').textContent = section.title;
  document.getElementById('blurb').textContent = section.blurb;

  const filter = state.filter.toLowerCase();
  const rows = section.entries.filter(
    (entry) => !filter || entry.label.toLowerCase().includes(filter) || entry.key.toLowerCase().includes(filter),
  );
  const container = document.getElementById('rows');
  container.replaceChildren(
    ...(rows.length ? rows.map(rowFor) : [el('p', { class: 'muted', text: 'Nothing matches.' })]),
  );
}

document.getElementById('search').addEventListener('input', (event) => {
  state.filter = event.target.value;
  render();
});

(async () => {
  const response = await fetch('/api/state');
  if (!response.ok) {
    window.location.href = '/';
    return;
  }
  state.data = await response.json();
  state.themes = state.data.themes || [];
  state.section = state.data.sections[0]?.id || null;
  applyTheme(state.data.theme);
  fillThemePicker();
  render();
})();
