'use strict';

// Pins the forgiving song search: the owner types an artist name, half a title
// or a line of "official video", and the song still comes up first.
const { test, assert, eq, run } = require('./helpers/harness');
const { cleanQuery, searchTerms, queryTokens, rankTracks } = require('../src/musicbot/music/query');

const track = (title, artist, seconds, extra = {}) => ({
  title,
  artist,
  duration: seconds,
  durationMs: seconds * 1000,
  url: `https://soundcloud.com/someone/${encodeURIComponent(title)}`,
  ...extra,
});

const results = () => [
  track('Blinding Lights (Cover)', 'Some Cover Guy', 200),
  track('Blinding Lights (Sped Up)', 'nightcore kid', 150),
  track('Blinding Lights', 'The Weeknd', 200),
  track('Blinding Lights preview', 'clips', 18),
  track('Blinding Lights (Remix)', 'DJ X', 180),
];

const titles = (list) => list.map((item) => item.title);

test('the query drops the words people paste around a song', () => {
  eq(cleanQuery('Drake - One Dance (Official Video) Lyrics'), 'drake one dance');
  eq(cleanQuery('كلمات اغنية ما تيجي نتراقص'), 'ما تيجي نتراقص');
  eq(cleanQuery('  SONG   name  '), 'song name');
});

test('the typed query is kept as a second attempt', () => {
  eq(searchTerms('Drake - One Dance Official Video'), ['drake one dance', 'Drake - One Dance Official Video']);
  eq(searchTerms('blinding lights'), ['blinding lights']);
  // A query that is nothing but noise keeps its own words instead of going empty.
  eq(searchTerms('official video'), ['official video']);
  eq(searchTerms('   '), []);
});

test('an artist name on its own still puts the song first', () => {
  const ranked = rankTracks(results(), 'The Weeknd');
  eq(ranked[0].title, 'Blinding Lights');
  assert(ranked.length === 4, `the 18s clip is dropped, got ${ranked.length}`);
});

test('a missing word in the title still lands on the song', () => {
  eq(rankTracks(results(), 'blinding lights weeknd')[0].title, 'Blinding Lights');
  eq(rankTracks(results(), 'blinding')[0].title, 'Blinding Lights');
});

test('a stray "official video" does not change the answer', () => {
  eq(titles(rankTracks(results(), 'Blinding Lights Official Video')), titles(rankTracks(results(), 'blinding lights')));
});

test('a version the owner asked for is allowed to win', () => {
  eq(rankTracks(results(), 'blinding lights remix')[0].title, 'Blinding Lights (Remix)');
  eq(rankTracks(results(), 'blinding lights cover')[0].title, 'Blinding Lights (Cover)');
  // Without the ask, the plain song stays on top.
  eq(rankTracks(results(), 'blinding lights')[0].title, 'Blinding Lights');
});

test('a clip never wins over the song', () => {
  const ranked = rankTracks(results(), 'blinding lights preview');
  assert(!ranked.some((item) => item.title.includes('preview')), 'the clip is dropped');
});

test('a query no result carries keeps the provider order', () => {
  const arabic = [track('حاجة', 'حد', 200), track('حاجة تانية', 'حد تاني', 200)];
  eq(titles(rankTracks(arabic, 'hello world')), ['حاجة', 'حاجة تانية']);
});

test('the tokens are the meaningful words only', () => {
  eq(queryTokens('Blinding Lights Official Video'), ['blinding', 'lights']);
  eq(queryTokens('اغنية ما تيجي'), ['ما', 'تيجي']);
});

run('music search');
