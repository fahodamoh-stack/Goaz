'use strict';

// The looks the web dashboard can wear. Each id matches a block in style.css
// that sets the full token set, so a theme is a finished look and never a
// half-applied palette. Adding one means adding a block there and an entry here.
const THEMES = [
  {
    id: 'midnight',
    name: 'Midnight',
    description: 'Discord-dark slate with the blurple accent. The default.',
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
    description: 'Dark violet with a pink edge for the selected row.',
    dark: true,
  },
  {
    id: 'sandstone',
    name: 'Sandstone',
    description: 'Warm cream panels with a terracotta accent. Easy in daylight.',
    dark: false,
  },
  {
    id: 'paper',
    name: 'Paper',
    description: 'Plain white and ink with a blue accent. Highest contrast.',
    dark: false,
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
