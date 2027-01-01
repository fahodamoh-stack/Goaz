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

// The sidebar keeps the dashboard's own sections and order; the groups are
// navigation only, so nothing here can move a setting or rename a section.
const NAV_GROUPS = [
  { label: 'Server', sections: ['welcome'] },
  { label: 'Moderation', sections: ['logs', 'protection'] },
  { label: 'Economy', sections: ['economy', 'levels', 'shop'] },
  { label: 'Voice', sections: ['music'] },
  { label: 'Support', sections: ['tickets'] },
  { label: 'Roles', sections: ['autoroles'] },
  { label: 'System', sections: ['general', 'bot'] },
];

const NAV_ICONS = {
  welcome: 'M4 11l8-7 8 7v9H4z M9 20v-6h6v6',
  logs: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  protection: 'M12 3l7 3v6c0 4.4-2.9 7.4-7 9-4.1-1.6-7-4.6-7-9V6z',
  economy:
    'M4 8.2c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 8.2v3.6c0 1.7 3.6 3 8 3s8-1.3 8-3V8.2M4 14.4c0 1.7 3.6 3 8 3s8-1.3 8-3',
  levels: 'M4 20V11M10 20V5M16 20v-6M22 20H2',
  shop: 'M5.5 8h13l1 12h-15zM9 8V6.2a3 3 0 016 0V8',
  music: 'M9 18V5.5l10-2V16M9 18a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM19 16a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z',
  tickets: 'M3.5 8.5h17v2.6a1.9 1.9 0 000 3.8v2.6h-17v-2.6a1.9 1.9 0 000-3.8z',
  autoroles:
    'M8.5 11.5a3.2 3.2 0 100-6.4 3.2 3.2 0 000 6.4zM2 20c0-3.1 2.9-5.4 6.5-5.4S15 16.9 15 20M17.5 11.5a3.2 3.2 0 100-6.4M22 20c0-2.6-1.7-4.5-4.2-5',
  general: 'M4 7h9M17.5 7H20M4 17h4M12.5 17H20M15.5 4.2v5.6M8.5 14.2v5.6',
  bot: 'M12 3.2v2.6M6 8.5h12v11H6zM9.5 13h.01M14.5 13h.01M9.5 16.5h5',
  fallback: 'M12 4a8 8 0 100 16 8 8 0 000-16z',
};

function navIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'nav-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', NAV_ICONS[name] || NAV_ICONS.fallback);
  svg.append(path);
  return svg;
}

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

function badgesFor(entry) {
  const badges = [];
  if (entry.overridden) badges.push(el('span', { class: 'badge warn', text: 'changed from .dash' }));
  if (!entry.editable) badges.push(el('span', { class: 'badge info', text: 'Discord only' }));
  return badges;
}

function rowFor(entry) {
  const label = el('div', { class: 'row-text' }, [
    el('div', { class: 'row-title' }, [el('span', { class: 'label', text: entry.label }), ...badgesFor(entry)]),
    el('div', { class: 'meta' }, [
      el('code', { text: entry.key }),
      entry.hint ? el('span', { class: 'hint', text: `· ${entry.hint}` }) : null,
    ]),
  ]);

  // A value the dashboard cannot write is shown as text, not as a disabled
  // field: nothing here is waiting to be saved. A switch keeps its shape and
  // only dims, so the row still says what kind of setting it is.
  if (!entry.editable) {
    const shown =
      entry.kind === 'bool'
        ? (() => {
            const toggle = inputFor(entry);
            toggle.disabled = true;
            toggle.setAttribute('aria-label', entry.label);
            return toggle;
          })()
        : el('span', { class: 'readout', text: display(entry) });
    return el('div', { class: 'row readonly' }, [label, el('div', { class: 'value' }, [shown])]);
  }

  const input = inputFor(entry);
  input.setAttribute('aria-label', entry.label);
  const value = el('div', { class: 'value' }, [input]);

  const save = el('button', { class: 'save', type: 'button', text: 'Save' });
  save.setAttribute('aria-label', `Save ${entry.label}`);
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

// Editable settings and Discord-owned values read as two cards, so a row you
// cannot change never looks like one you can.
function cardFor(title, meta, rows) {
  return el('section', { class: 'card' }, [
    el('header', { class: 'card-head' }, [el('h2', { text: title }), el('p', { class: 'card-meta', text: meta })]),
    el('div', { class: 'card-body' }, rows),
  ]);
}

function navFor(sections) {
  const groupOf = new Map();
  for (const group of NAV_GROUPS) for (const id of group.sections) groupOf.set(id, group.label);

  const groups = [];
  for (const section of sections) {
    const label = groupOf.get(section.id) || 'More';
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.sections.push(section);
    else groups.push({ label, sections: [section] });
  }

  return groups.map((group) =>
    el('div', { class: 'nav-group' }, [
      el('p', { class: 'nav-group-label', text: group.label }),
      ...group.sections.map((section) =>
        el(
          'button',
          {
            type: 'button',
            class: section.id === state.section ? 'active' : '',
            'aria-current': section.id === state.section ? 'page' : 'false',
            onClick: () => {
              state.section = section.id;
              render();
            },
          },
          [
            navIcon(section.id),
            el('span', { class: 'nav-text', text: section.title }),
            el('span', { class: 'count', text: String(section.entries.length) }),
          ],
        ),
      ),
    ]),
  );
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

  document.getElementById('sections').replaceChildren(...navFor(data.sections));

  const section = data.sections.find((item) => item.id === state.section) || data.sections[0];
  document.getElementById('title').textContent = section.title;
  document.getElementById('blurb').textContent = section.blurb;

  const filter = state.filter.toLowerCase();
  const rows = section.entries.filter(
    (entry) => !filter || entry.label.toLowerCase().includes(filter) || entry.key.toLowerCase().includes(filter),
  );
  const container = document.getElementById('rows');

  if (!rows.length) {
    container.replaceChildren(
      el('section', { class: 'card' }, [
        el('p', { class: 'empty' }, [
          el('strong', { text: 'Nothing matches.' }),
          el('span', { text: 'Try a shorter search, or clear the box to see every setting in this section.' }),
        ]),
      ]),
    );
    return;
  }

  const editable = rows.filter((entry) => entry.editable);
  const managed = rows.filter((entry) => !entry.editable);
  const cards = [];
  if (editable.length) {
    cards.push(
      cardFor('Settings', `${editable.length} ${editable.length === 1 ? 'setting' : 'settings'}`, editable.map(rowFor)),
    );
  }
  if (managed.length) {
    cards.push(cardFor('Managed in Discord', `${managed.length} read-only`, managed.map(rowFor)));
  }
  container.replaceChildren(...cards);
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
