'use strict';

// The looks the web dashboard can wear. Each id matches a block in style.css
// that sets the full token set, so a theme is a finished look and never a
// half-applied palette. Adding one means adding a block there and an entry here.
//
// The ids are the ones the dashboard has always saved, so a preference stored
// before this redesign still resolves to a real theme. The names are unchanged
// too; what changed is that all six are now members of one dark family
// ("Goaz Nocturne"), which is why every entry is marked dark.
const THEMES = [
  {
    id: 'midnight',
    name: 'Midnight',
    description: 'The Nocturne default: charcoal surfaces with an indigo accent.',
    dark: true,
  },
  {
    id: 'obsidian',
    name: 'Obsidian',
    description: 'Near-black with a gold accent. Reads like a brand mark on a black card.',
    dark: true,
  },
  {
    id: 'nile',
    name: 'Nile',
    description: 'Deep teal with a bright turquoise accent.',
    dark: true,
  },
  {
    id: 'aurora',
    name: 'Aurora',
    description: 'Dark violet with a soft lilac accent.',
    dark: true,
  },
  {
    id: 'sandstone',
    name: 'Sandstone',
    description: 'Warm charcoal with a copper accent. Easier on the eyes at night.',
    dark: true,
  },
  {
    id: 'paper',
    name: 'Paper',
    description: 'Cool slate with the highest contrast and a clear blue accent.',
    dark: true,
  },
];

const DEFAULT_THEME = 'midnight';
const THEME_IDS = THEMES.map((theme) => theme.id);

function isTheme(id) {
  return THEME_IDS.includes(String(id || ''));
}

function themeOrDefault(id) {
  return isTheme(id) ? String(id) : DEFAULT_THEME;
}

module.exports = { THEMES, THEME_IDS, DEFAULT_THEME, isTheme, themeOrDefault };
