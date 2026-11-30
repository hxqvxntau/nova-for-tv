// Android TV host for the NOVA interface.
// Re-implements the Electron main process (electron/main.cjs) inside the
// WebView and exposes the same window.kadr API the React UI expects.
// Pure logic modules from NOVA's electron/ folder are reused as-is.

import { nativeFetch, readFile, writeFile, player, onPlayerEvent, systemLanguages, openExternal, exitApp, isAndroid } from './native.js';
import { installTvNavigation, focusPlayerSlot } from './tv-navigation.js';
import englishMessages from '../nova/electron/locales/en.json';
import premieresSeed from '../nova/electron/premieres-seed.json';
import { resolveLanguage } from '../nova/electron/language.cjs';
import { SOURCE, API, webUrl, contentInfo, movieId, normalizeMovie, parseBlacklist, normalizePlayers, contentWarnings } from '../nova/electron/core.cjs';
import { metadataEndpoint, metadataPage, catalogParams, filterCatalogPage, externalTitle } from '../nova/electron/library-source.cjs';
import { plotWords, findPlotMovies } from '../nova/electron/plot-search.cjs';
import { VIDEO_PROBE, playedDelta, watchProgress, seriesEpisodeEnded } from '../nova/electron/playback.cjs';
import { castQuery, castCredits } from '../nova/electron/cast-credits.cjs';
import { createUpcoming } from '../nova/electron/upcoming.cjs';
import { releaseTransition, dismissReleaseNotices } from '../nova/electron/releases.cjs';
import { createRatings } from '../nova/electron/ratings.cjs';
import { createRecommendationSource } from '../nova/electron/recommendation-source.cjs';
import { cleanTaste, rateMovie, GENRES } from '../nova/electron/taste.cjs';
import { trailerDestination } from '../nova/electron/trailers.cjs';
import { normalViewBounds } from '../nova/electron/view-layout.cjs';

const timeout = ms => AbortSignal.timeout(ms);
const chromiumFetch = (url, init = {}) => nativeFetch(url, init);

// ---------- persistent state ----------
const readJson = (name, fallback = null) => { try { const raw = readFile(name); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; } };
const writeJson = (name, value) => writeFile(name, JSON.stringify(value));

let language = 'ru';
let languageMode = 'system';
const uiText = (message, ...values) => {
  const template = language === 'en' && Object.hasOwn(englishMessages, message) ? englishMessages[message] : message;
  return template.replace(/\{(\d+)\}/g, (match, index) => Number(index) < values.length ? String(values[Number(index)]) : match);
};

function cleanMovie(m) {
  let trailer = '';
  try { if (m?.trailer) trailer = webUrl(m.trailer); } catch {}
  return {
    id: movieId(m?.id), type: m.type === 'series' ? 'series' : 'film',
    title: String(m.title || `Фильм ${m.id}`).slice(0, 250), original: String(m.original || '').slice(0, 250),
    year: Number(m.year) || null, rating: Number(m.rating) || null,
    poster: m.poster ? webUrl(m.poster) : '', cover: m.cover ? webUrl(m.cover) : '',
    age: String(m.age || '').replace(/\D/g, ''),
    contentWarnings: contentWarnings(m.contentWarnings), trailer,
    genres: (Array.isArray(m.genres) ? m.genres : []).map(g => String(g).slice(0, 80)).slice(0, 5),
    description: String(m.description || '').slice(0, 4000),
    seasons: Number.isInteger(m.seasons) && m.seasons > 0 && m.seasons < 10000 ? m.seasons : undefined,
    premiereDate: /^\d{4}-\d{2}-\d{2}$/.test(m.premiereDate || '') ? m.premiereDate : undefined,
    imdbId: /^tt\d{7,10}$/.test(m.imdbId || '') ? m.imdbId : '', imdbRating: Number(m.imdbRating) > 0 && Number(m.imdbRating) <= 10 ? Number(m.imdbRating) : null,
    directors: String(m.directors || '').slice(0, 600), actors: String(m.actors || '').slice(0, 800), country: String(m.country || '').slice(0, 250), runtime: Number(m.runtime) > 0 && Number(m.runtime) < 2000 ? Number(m.runtime) : null,
  };
}

const MAX_AVATAR = 400 * 1024;
function profileName(value) {
  if (typeof value !== 'string') throw new Error('Введите ник');
  const name = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!name || [...name].length > 40 || /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/u.test(name)) throw new Error('Ник должен содержать от 1 до 40 символов');
  return name;
}
function profileAvatar(value) {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_AVATAR / 3) * 4 + 22 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Выберите изображение PNG, JPEG или WebP');
  return value;
}
function readProfile(raw) {
  let name = 'Моя NOVA', avatar = '';
  try { name = profileName(raw?.name); } catch {}
  if (name === 'Мой Кадр') name = 'Моя NOVA';
  try { avatar = profileAvatar(raw?.avatar || ''); } catch {}
  return { name, avatar };
}

let state = { profile: readProfile(null), favorites: [], history: [], releases: [], sites: [], scores: {}, theme: 'dark', motion: true, glassBackground: true, taste: cleanTaste({}, cleanMovie), sidebarCollapsed: false, preferredProvider: '' };

function loadState() {
  const savedLanguage = readJson('language.json');
  if (savedLanguage === 'ru' || savedLanguage === 'en') languageMode = savedLanguage;
  language = resolveLanguage(languageMode, systemLanguages());
  const saved = readJson('library.json');
  if (saved) {
    try {
      state.profile = readProfile(saved.profile);
      state.taste = cleanTaste(saved.taste, cleanMovie);
      state.scores = Object.fromEntries(Object.values(saved.scores || {}).flatMap(score => {
        if (!Number.isInteger(score?.value) || score.value < 1 || score.value > 10) return [];
        try { const movie = cleanMovie(score.movie); return [[movie.id, { movie, value: score.value }]]; } catch { return []; }
      }));
      state.sidebarCollapsed = saved.sidebarCollapsed === true;
      state.preferredProvider = typeof saved.preferredProvider === 'string' ? saved.preferredProvider.slice(0, 100) : '';
      state.favorites = (saved.favorites || []).flatMap(m => { try { return [cleanMovie(m)]; } catch { return []; } });
      state.history = (saved.history || []).flatMap(m => { try { return [{ ...cleanMovie(m), openedAt: String(m.openedAt || ''), watchedSeconds: Math.max(0, Math.min(1e8, Number(m.watchedSeconds) || 0)), lastWatchedAt: String(m.lastWatchedAt || ''), watchedDuration: Number(m.watchedDuration) > 600 && Number(m.watchedDuration) < 200000 ? Number(m.watchedDuration) : undefined, watchedRanges: (Array.isArray(m.watchedRanges) ? m.watchedRanges : []).filter(r => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[0] >= 0 && r[1] > r[0] && r[1] < 200000).slice(-300), completed: m.completed === true }]; } catch { return []; } }).slice(0, 80);
      state.releases = (saved.releases || []).flatMap(m => { try { return [{ ...cleanMovie(m), addedAt: String(m.addedAt || ''), available: typeof m.available === 'boolean' ? m.available : null, checkedAt: String(m.checkedAt || ''), availableAt: String(m.availableAt || ''), unread: m.unread === true, noticeDismissed: m.noticeDismissed === true }]; } catch { return []; } }).slice(0, 50);
      state.sites = (saved.sites || []).flatMap(s => { try { return [{ id: String(s.id), name: String(s.name).slice(0, 50), url: webUrl(s.url) }]; } catch { return []; } }).slice(0, 20);
    } catch {}
  }
  const appearance = readJson('appearance.json', {});
  state.theme = appearance.theme === 'light' ? 'light' : 'dark'; // TV default: dark
  state.motion = appearance.motion !== false;
  state.glassBackground = appearance.glassBackground !== false;
  const cache = readJson('restrictions.json');
  if (Array.isArray(cache?.ids) && Number.isFinite(cache.at)) { blacklist = new Set(cache.ids); blacklistTime = cache.at; }
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  const { theme, motion, glassBackground, ...library } = state;
  writeJson('library.json', library);
  return Promise.resolve();
}
function saveAppearance() { writeJson('appearance.json', { theme: state.theme, motion: state.motion, glassBackground: state.glassBackground }); }

// ---------- events to the UI ----------
const listeners = new Map();
function on(channel, listener) {
  if (!listeners.has(channel)) listeners.set(channel, new Set());
  listeners.get(channel).add(listener);
  return () => listeners.get(channel)?.delete(listener);
}
function send(channel, ...args) {
  for (const listener of listeners.get(channel) || []) {
    try { listener(...args); } catch (error) { console.error(channel, error); }
  }
}

// ---------- catalog source (same logic as main.cjs) ----------
const tabs = new Map(), knownMovies = new Map(), catalogCache = new Map(), playerCache = new Map();
const searchCache = new Map(), metadataPending = new Map();
let active = null, concealed = false, menuHidden = false, nextTab = 1, fullscreen = false;
let metadataBase = '', metadataAt = 0, endpointPending, blacklist, blacklistTime = 0, blacklistPending;
let viewRect = { x: 16, y: 212, width: 1248, height: 480 };
let checkingReleases = false, lastProgressSave = 0;

async function fetchText(url) {
  let response;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await chromiumFetch(url, { signal: timeout(25000), timeout: 25000, headers: { Accept: 'application/json, text/plain, */*', Referer: SOURCE + '/' } });
      if (![429, 503].includes(response.status) || attempt === 2) break;
      await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  } catch { throw new Error('Не удалось связаться с источником. Проверьте подключение и повторите.'); }
  if (!response.ok) throw new Error(`Источник ответил ${response.status}. Попробуйте позже.`);
  const text = await response.text();
  if (text.length > 4_000_000) throw new Error('Слишком большой ответ источника');
  return text;
}

async function sourceSearch(query, page = 1) {
  if (typeof query !== 'string' || (!/^[1-9]\d{0,11}$/.test(query.trim()) && query.trim().length < 2) || query.length > 250 || !Number.isInteger(page) || page < 1 || page > 1000) throw new Error('Введите название, ID или ссылку на фильм');
  const text = query.trim();
  const info = contentInfo(text);
  const id = info?.id || (/^[1-9]\d{0,11}$/.test(text) ? movieId(text) : null);
  if (/^https?:\/\//i.test(text) && !info) return { movies: [], nextPage: null };
  return metadataRequest(id ? { kp: String(id) } : { name: text, list: '1', page: String(page) }, page);
}

async function externalTitleSearch({ imdb, tmdb, type }) {
  const result = await metadataRequest(imdb ? { imdb } : { tmdb }, 1);
  return { nextPage: null, movies: result.movies.filter(movie => (imdb ? movie.imdbId === imdb : movie.tmdbId === tmdb) && (!type || movie.type === type)) };
}

const titleKey = value => (value || '').toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]/gu, '');

async function matchPlotTitle({ id, imdb, tmdb, type, title, year }) {
  if (id) {
    const movie = knownMovies.get(id) || (await sourceSearch(String(id)).catch(() => null))?.movies.find(movie => movie.id === id);
    if (movie) return movie;
  }
  for (const external of [imdb && { imdb }, tmdb && { tmdb, type }].filter(Boolean)) {
    const [movie] = (await externalTitleSearch(external).catch(() => ({ movies: [] }))).movies;
    if (movie) return movie;
  }
  if (!title || !year) return undefined;
  const { movies } = await sourceSearch(title.slice(0, 250));
  return movies.find(movie => movie.year === year && (!type || movie.type === type) && [movie.title, movie.original].some(name => titleKey(name) === titleKey(title)));
}

async function searchCatalog(query, page = 1, requestId) {
  if (typeof query !== 'string' || query.length > 500) throw new Error('Введите название, ID или ссылку на фильм');
  const text = query.trim();
  const external = externalTitle(text);
  if (external) return externalTitleSearch(external);
  const words = plotWords(text);
  if (page !== 1 || words.length < 2 || /^https?:\/\//i.test(text)) return sourceSearch(text, page);
  const titleResult = text.length <= 250 ? await sourceSearch(text).catch(error => ({ error })) : { movies: [], nextPage: null };
  const exactTitle = titleResult.movies?.some(movie => [movie.title, movie.original].some(title => titleKey(title) === titleKey(text)));
  const description = (text.match(/\p{L}+/gu)?.length ?? 0) >= 5;
  if (exactTitle || (titleResult.movies?.length && !description && words.length < 4)) return titleResult;
  const movies = await findPlotMovies(text, async url => {
    const response = await chromiumFetch(url, { headers: { 'User-Agent': 'NOVA (https://github.com/DeLorean-bot/NOVA)', Accept: 'application/json' }, signal: timeout(6500), timeout: 6500 });
    if (!response.ok) throw new Error('Поиск по сюжету временно недоступен.');
    const body = await response.json();
    if (body.error) throw new Error('Поиск по сюжету временно недоступен.');
    return body;
  }, matchPlotTitle, phase => { if (Number.isSafeInteger(requestId)) send('search-phase', requestId, phase); }).catch(error => {
    if (titleResult.movies?.length) return [];
    throw titleResult.error || error;
  });
  if (!movies.length && titleResult.error) throw titleResult.error;
  const titles = titleResult.movies ?? [];
  return { movies: [...new Map((description ? [...movies, ...titles] : [...titles, ...movies]).map(movie => [movie.id, movie])).values()], nextPage: titleResult.nextPage ?? null };
}

async function sourceBrowse(type, page = 1, options) {
  const params = catalogParams(type, page, options);
  return filterCatalogPage(await metadataRequest(params, page), type, options);
}

async function metadataRequest(params, page) {
  const key = new URLSearchParams(params).toString().toLocaleLowerCase('ru');
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.result;
  const pending = metadataPending.get(key);
  if (pending) return pending;
  const request = fetchMetadata(params, page, key);
  metadataPending.set(key, request);
  try { return await request; } finally { metadataPending.delete(key); }
}

async function fetchMetadata(params, page, key) {
  if (!metadataBase || Date.now() - metadataAt > 60 * 60 * 1000) {
    endpointPending ??= fetchText(SOURCE + '/titlename.js').then(script => { metadataBase = metadataEndpoint(script); metadataAt = Date.now(); }).finally(() => { endpointPending = undefined; });
    await endpointPending;
  }
  const url = new URL(metadataBase);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  let body;
  try { body = JSON.parse(await fetchText(url.href)); } catch { throw new Error('Каталог недоступен. Проверьте подключение и повторите.'); }
  const result = metadataPage(body, page);
  for (const movie of result.movies) {
    const previous = knownMovies.get(movie.id);
    knownMovies.set(movie.id, { ...previous, ...movie, cover: previous?.cover || '', poster: movie.poster || previous?.poster || '', age: movie.age || previous?.age || '', contentWarnings: movie.contentWarnings?.length ? movie.contentWarnings : previous?.contentWarnings || [], premiereDate: movie.premiereDate || previous?.premiereDate });
  }
  searchCache.set(key, { at: Date.now(), result });
  if (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value);
  return result;
}

async function playersFor(id, fresh = false) {
  const cached = playerCache.get(id);
  if (!fresh && cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.providers;
  const body = JSON.parse(await fetchText(`${API}/api/players?kinopoisk=${movieId(id)}`));
  if (!Array.isArray(body.data)) throw new Error('Не удалось проверить доступные плееры.');
  const providers = normalizePlayers(body.data);
  playerCache.set(id, { providers, at: Date.now() });
  return providers;
}

async function restrictions() {
  if (blacklist && Date.now() - blacklistTime < 60 * 60 * 1000) return blacklist;
  blacklistPending ??= (async () => {
    try {
      blacklist = parseBlacklist(await fetchText(SOURCE + '/blacklist.js'));
      blacklistTime = Date.now();
      writeJson('restrictions.json', { at: blacklistTime, ids: [...blacklist] });
    } catch {
      if (!blacklist || Date.now() - blacklistTime > 24 * 60 * 60 * 1000) throw new Error('Не удалось проверить доступность каталога у источника. Проверьте интернет.');
    }
    return blacklist;
  })().finally(() => { blacklistPending = undefined; });
  return blacklistPending;
}

async function catalog(type, page) {
  if (!['films', 'series'].includes(type) || !Number.isInteger(page) || page < 1 || page > 34) throw new Error('Некорректная страница каталога');
  const key = `${type}-${page}`;
  const cached = catalogCache.get(key);
  if (cached && Date.now() - cached.at < 15 * 60 * 1000) return cached.result;
  const blocked = await restrictions();
  const body = JSON.parse(await fetchText(`${API}/api/popular?type=${type}&page=${page}`));
  if (!Array.isArray(body.data?.items)) throw new Error('Источник вернул неизвестный формат каталога');
  const movies = body.data.items.filter(item => !blocked.has(Number(item.id))).flatMap(item => {
    try { const movie = normalizeMovie(item); knownMovies.set(movie.id, movie); return [movie]; } catch { return []; }
  });
  const result = { movies, total: Number(body.data.total) || 0, hasMore: page < 34 && body.data.items.length > 0 && page * 30 < (Number(body.data.total) || 1000) };
  catalogCache.set(key, { at: Date.now(), result });
  return result;
}

const recommendationCandidates = createRecommendationSource({ catalog, browse: sourceBrowse, profile: () => state, blocked: restrictions });
const ratingsFor = createRatings(async url => {
  const response = await chromiumFetch(url, { signal: timeout(10000), timeout: 10000, headers: { Accept: 'application/json, text/html' } });
  if (!response.ok) throw new Error('Рейтинги временно недоступны');
  return response.text();
});

// ---------- tabs / native views ----------
function immersive() {
  const tab = tabs.get(active);
  return Boolean(fullscreen && tab && !concealed);
}

function tabState(t) {
  return {
    id: t.id, title: t.title, url: t.currentUrl || t.url, loading: Boolean(t.loading),
    canBack: Boolean(t.canBack), canForward: Boolean(t.canForward),
    error: t.error || '', detected: contentInfo(t.currentUrl || t.url), kind: t.kind,
    adblock: { enabled: true, blocked: t.blocked || 0 },
    movie: t.movie || null, playback: t.playback || null,
    providers: (t.providers || []).map(p => ({ name: p.name, translations: p.translations.map(x => ({ name: x.name, quality: x.quality })) })),
    provider: t.provider || 0, translation: t.translation ?? -1,
  };
}

function snapshot() {
  return { ...state, community: undefined, tabs: [...tabs.values()].map(tabState), active, source: SOURCE, immersive: immersive(), fullscreen };
}
function emit() { send('state', snapshot()); }

function providerHost(provider) {
  return ['alloha', 'turbo', 'veoveo'].includes(provider?.name.toLowerCase()) ? `${SOURCE}/` : '';
}

function layout() {
  const tab = tabs.get(active);
  const visible = Boolean(tab && !concealed && !menuHidden);
  player({ op: 'layout', active: visible ? tab.id : null, rect: viewRect, fullscreen: visible && fullscreen });
}

function loadRemote(t) {
  player({
    op: 'load', id: t.id, kind: t.kind,
    url: t.hostUrl || t.targetUrl,
    hostUrl: t.hostUrl || '', targetUrl: t.targetUrl,
    referer: !t.hostUrl && t.kind === 'player' ? SOURCE + '/' : '',
  });
}

function remoteTab({ title, url, kind = 'site', movie = null, providers = [], embedTrailer = true }) {
  const id = `tab-${nextTab++}`;
  const hostUrl = kind === 'trailer' && embedTrailer ? `${SOURCE}/` : kind === 'player' ? providerHost(providers[0]) : '';
  const t = { id, title, url, hostUrl, targetUrl: url, kind, movie, providers, provider: 0, translation: -1, error: '', blocked: 0 };
  tabs.set(id, t);
  player({ op: 'create', id, kind });
  activate(id);
  loadRemote(t);
  // On TV the player starts in fullscreen; Back reveals NOVA's controls.
  if (kind === 'player' || kind === 'trailer') setFullscreen(true);
  return id;
}

function activate(id) {
  if (fullscreen && !tabs.get(id)) fullscreen = false;
  active = id; layout(); emit();
}

function closeTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  tabs.delete(id);
  if (active === id) { active = null; fullscreen = false; }
  player({ op: 'destroy', id });
  layout(); emit();
}

function setFullscreen(value) {
  const was = fullscreen;
  fullscreen = Boolean(value) && Boolean(tabs.get(active));
  layout(); emit();
  // Leaving fullscreen: put the remote's focus on the video window.
  if (was && !fullscreen) setTimeout(focusPlayerSlot, 120);
}
function toggleFullscreen() { setFullscreen(!fullscreen); }

// Frames report video facts through the injected probe (see NovaPlayer.java).
const frameFacts = new Map();
function currentFacts(tabId) {
  const now = Date.now();
  const videos = [];
  for (const [key, entry] of frameFacts) {
    if (now - entry.at > 9000) { frameFacts.delete(key); continue; }
    if (entry.tab === tabId) videos.push(...entry.videos);
  }
  const video = videos.sort((a, b) => Number(b.duration > 600) - Number(a.duration > 600) || b.width * b.height - a.width * a.height)[0];
  if (!video) return null;
  const { cues = [], ...facts } = video;
  const finalEpisode = cues.some(cue => { try { return JSON.parse(cue)?.episode?.final === true; } catch { return false; } });
  return { ...facts, finalEpisode };
}

onPlayerEvent(event => {
  const t = tabs.get(event.tab);
  if (event.type === 'facts') {
    frameFacts.set(event.tab + '|' + event.frame, { tab: event.tab, at: Date.now(), videos: Array.isArray(event.videos) ? event.videos : [] });
    return;
  }
  if (event.type === 'back') { void handleBack(); return; }
  if (event.type === 'fullscreen') { setFullscreen(event.value); return; }
  if (!t) return;
  if (event.type === 'loading') { t.loading = true; t.error = ''; if (event.mainFrame) t.blocked = 0; }
  if (event.type === 'loaded') t.loading = false;
  if (event.type === 'navigate') { t.currentUrl = event.url; t.canBack = event.canBack; t.canForward = event.canForward; }
  if (event.type === 'title' && t.kind !== 'player') t.title = String(event.title || '').slice(0, 100) || t.title;
  if (event.type === 'blocked') t.blocked = (t.blocked || 0) + (event.count || 1);
  if (event.type === 'error') t.error = `Страница не загрузилась (${event.description || 'ошибка сети'}). Попробуйте другой плеер или обновите страницу.`;
  if (event.type === 'crashed') t.error = 'Процесс плеера завершился. Нажмите «Повторить» или выберите другой плеер.';
  if (event.type === 'popup' && t.kind !== 'player' && tabs.size < 10) { try { remoteTab({ title: new URL(webUrl(event.url)).hostname, url: webUrl(event.url) }); } catch {} }
  emit();
});

async function pollPlayback() {
  const tab = tabs.get(active);
  if (!tab || tab.kind !== 'player') return;
  const now = Date.now(), previous = tab.playback;
  const facts = currentFacts(tab.id);
  const elapsed = Math.min(10, (now - (tab.probedAt || now)) / 1000);
  const delta = playedDelta(previous, facts, elapsed);
  tab.probedAt = now; tab.playback = facts;
  const item = state.history.find(m => m.id === tab.movie?.id);
  if (delta > 0 && tab.movie && item) {
    Object.assign(item, watchProgress(item, previous, facts, elapsed, now));
    if (now - lastProgressSave > 15000) { lastProgressSave = now; await save(); emit(); }
  }
  const finished = item && facts?.ended && !tab.finishOffered && (item.type === 'film' ? item.completed : facts.finalEpisode && seriesEpisodeEnded(item, facts));
  if (finished && active === tab.id) {
    tab.finishOffered = true;
    item.completed = true;
    setFullscreen(false);
    send('watch-finished', item);
    await save(); emit();
  }
}

async function checkReleases(force = false) {
  if (checkingReleases) return;
  checkingReleases = true;
  try {
    for (const item of [...state.releases]) {
      if (!force && item.checkedAt && Date.now() - Date.parse(item.checkedAt) < 30 * 60 * 1000) continue;
      try {
        const available = (await playersFor(item.id, true)).length > 0;
        const index = state.releases.findIndex(m => m.id === item.id);
        if (index < 0) continue;
        state.releases[index] = releaseTransition(state.releases[index], available, new Date().toISOString());
      } catch { const current = state.releases.find(m => m.id === item.id); if (current) current.error = 'Проверка не удалась. Повторим позже.'; }
      await save(); emit();
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
  } finally { checkingReleases = false; }
}

// ---------- Back button (remote control) ----------
const OVERLAY_SELECTOR = '[role="dialog"],[role="menu"],[role="listbox"],.search-dialog,.search-overlay,.select-menu';
async function handleBack() {
  const focused = document.activeElement;
  if (fullscreen && tabs.get(active)) { setFullscreen(false); return; }
  if (focused && focused.matches?.('input,textarea,[contenteditable="true"]') && focused.value) { focused.blur(); return; }
  const before = document.querySelectorAll(OVERLAY_SELECTOR).length;
  const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true });
  (focused && focused !== document.body ? focused : document).dispatchEvent(escape);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
  await new Promise(resolve => setTimeout(resolve, 60));
  if (before > 0 || escape.defaultPrevented) return;
  // Page-level "back" buttons rendered by PageFrame.
  const back = document.querySelector('.page-frame .back-button, .page-back, button[aria-label="Назад"], button[aria-label="Back"]');
  if (back && back.offsetParent !== null) { back.click(); return; }
  if (active) { activate(null); return; }
  if (Date.now() - (handleBack.lastHome || 0) < 2500) { exitApp(); return; }
  handleBack.lastHome = Date.now();
  showToast(language === 'en' ? 'Press Back again to exit' : 'Нажмите «Назад» ещё раз, чтобы выйти');
}

function showToast(text) {
  const toast = document.createElement('div');
  toast.className = 'nova-tv-toast';
  toast.textContent = text;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2400);
}

// ---------- window.kadr ----------
const feedbackUndo = new Map(); let feedbackSequence = 0;
const opinion = id => state.taste.liked.some(m => m.id === id) ? 'like' : state.taste.disliked.some(m => m.id === id) ? 'dislike' : state.taste.hidden.some(m => m.id === id) ? 'hide' : 'reset';
const feedback = (movie, message, undoToken) => send('feedback', { id: String(++feedbackSequence), movie, message: uiText(message), undoToken });
const rate = async (input, action) => {
  const movie = cleanMovie(input), previous = opinion(movie.id); rateMovie(state.taste, movie, action); const next = opinion(movie.id);
  await save(); emit();
  const token = `${Date.now()}-${feedbackSequence + 1}`; feedbackUndo.set(token, { movie, previous, next });
  while (feedbackUndo.size > 20) feedbackUndo.delete(feedbackUndo.keys().next().value);
  feedback(movie, next === 'like' ? 'Будем рекомендовать больше похожего' : next === 'dislike' ? 'Будем рекомендовать меньше похожего' : next === 'hide' ? 'Больше не появится в рекомендациях' : 'Оценка отменена', token);
};

const posterCache = new Map();
const MISSING_POSTER = 'fbf36d5f304807e57113972f88ab9170f428fc57d27607bf1bd889b974513fde';
async function posterStatus(input, size = 'small') {
  const id = movieId(input);
  if (!['small', 'large'].includes(size)) throw new Error('Некорректный размер афиши');
  const key = id + size;
  if (posterCache.has(key)) return posterCache.get(key);
  const request = (async () => {
    const url = size === 'large' ? `https://st.kp.yandex.net/images/film_big/${id}.jpg` : `https://st.kp.yandex.net/images/film_iphone/iphone360_${id}.jpg`;
    const response = await chromiumFetch(url, { signal: timeout(6000), timeout: 6000, binary: true });
    if (!response.ok) return { missing: true };
    const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
    const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    return { missing: hex === MISSING_POSTER };
  })().catch(() => ({ missing: false }));
  posterCache.set(key, request);
  if (posterCache.size > 500) posterCache.delete(posterCache.keys().next().value);
  return request;
}

const upcoming = createUpcoming(async url => {
  const response = await chromiumFetch(url, { signal: timeout(25000), timeout: 25000, headers: { Accept: 'application/sparql-results+json', 'User-Agent': 'KadrDesktop/0.6.0 (film release calendar)' } });
  if (!response.ok) throw new Error(`Календарь премьер временно недоступен (${response.status})`);
  return response.text();
}, {
  preferRest: true,
  read: async () => readJson('premieres.json') || premieresSeed,
  write: async value => { writeJson('premieres.json', value); },
});

const creditCache = new Map();
const handlers = {
  state: () => snapshot(),
  updateStatus: () => ({ phase: 'idle' }),
  checkUpdate: () => {},
  applyUpdate: () => {},
  catalog,
  search: searchCatalog,
  browse: sourceBrowse,
  upcoming: () => upcoming(),
  posterStatus,
  language: async value => {
    if (!['system', 'ru', 'en'].includes(value)) throw new Error('Неизвестный язык');
    languageMode = value; writeJson('language.json', value);
    language = resolveLanguage(languageMode, systemLanguages());
    return language;
  },
  episodeEnded: async () => {
    const tab = tabs.get(active);
    if (tab?.kind !== 'player') return false;
    const item = state.history.find(movie => movie.id === tab.movie?.id);
    return seriesEpisodeEnded(item, currentFacts(tab.id));
  },
  finishSeries: async input => {
    const id = movieId(input);
    const tab = tabs.get(active);
    const item = state.history.find(movie => movie.id === id);
    if (tab?.kind !== 'player' || tab.movie?.id !== id || !seriesEpisodeEnded(item, currentFacts(tab.id))) throw new Error('Дождитесь окончания серии.');
    item.completed = true; tab.finishOffered = true;
    await save(); emit();
  },
  castCredits: async input => {
    const id = movieId(input);
    if (creditCache.has(id)) return creditCache.get(id);
    const response = await chromiumFetch(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(castQuery(id))}`, { headers: { Accept: 'application/sparql-results+json', 'User-Agent': 'NOVA (https://github.com/DeLorean-bot/NOVA)' }, signal: timeout(6500), timeout: 6500 });
    if (!response.ok) return [];
    const result = castCredits(await response.json());
    if (creditCache.size >= 32) creditCache.delete(creditCache.keys().next().value);
    creditCache.set(id, result);
    return result;
  },
  recommendations: async refresh => ({ ...await recommendationCandidates(refresh), seen: state.taste.seen }),
  rateMovie: rate,
  undoFeedback: async token => {
    const entry = feedbackUndo.get(token); if (!entry) return; feedbackUndo.delete(token); if (opinion(entry.movie.id) !== entry.next) return;
    rateMovie(state.taste, entry.movie, 'reset'); if (entry.previous !== 'reset') rateMovie(state.taste, entry.movie, entry.previous); await save(); emit(); feedback(entry.movie, 'Оценка отменена');
  },
  tasteGenres: async (genres, blockedGenres) => {
    if (![genres, blockedGenres].every(a => Array.isArray(a) && a.length <= GENRES.length && a.every(g => GENRES.includes(g)))) throw new Error('Некорректный выбор жанров');
    state.taste = cleanTaste({ ...state.taste, genres, blockedGenres }, cleanMovie); await save(); emit();
  },
  recommendationsSeen: async ids => {
    if (!Array.isArray(ids) || ids.length > 25 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) return;
    const next = [...new Set([...state.taste.seen.filter(id => !ids.includes(id)), ...ids])].slice(-150);
    if (JSON.stringify(next) === JSON.stringify(state.taste.seen)) return;
    state.taste.seen = next; await save(); emit();
  },
  filmMenu: () => {},
  details: async input => {
    const movie = cleanMovie(input);
    let result;
    try { result = (await sourceSearch(String(movie.id))).movies[0]; } catch (error) { if (movie.description) return movie; throw error; }
    if (!result) return movie;
    return { ...movie, ...result, cover: movie.cover || knownMovies.get(movie.id)?.cover || '' };
  },
  ratings: (imdbId, type) => ratingsFor(String(imdbId), type),
  communityTop: async () => [],
  communityRating: async () => null,
  setCommunityConsent: async () => false,
  copyCommunityGithubCode: async () => false,
  openCommunityGithub: () => {}, cancelCommunityGithub: () => {}, reconnectCommunityGithub: () => {},
  dismissCommunityInvitation: () => {}, reconnectCommunity: () => {},
  scoreTitle: async (value, score) => {
    const id = movieId(value);
    if (score === null) delete state.scores[id];
    else {
      if (!Number.isInteger(score) || score < 1 || score > 10) throw new Error('Оценка должна быть от 1 до 10');
      const movie = state.scores[id]?.movie || state.history.find(movie => movie.id === id && movie.completed);
      if (!movie) throw new Error('Оценить можно после просмотра.');
      state.scores[id] = { movie: cleanMovie(movie), value: score };
    }
    await save(); emit();
  },
  trailerPreview: async () => null,
  trailerPreviewBounds: () => {},
  trailer: async input => {
    const id = movieId(typeof input === 'object' ? input?.id : input);
    let movie = { ...(typeof input === 'object' ? cleanMovie(input) : knownMovies.get(id) || { id, title: `Фильм ${id}`, type: 'film' }) };
    const known = knownMovies.get(id); if (known) movie = { ...movie, ...known };
    const destination = trailerDestination(movie);
    const existing = [...tabs.values()].find(t => t.kind === 'trailer');
    if (existing) closeTab(existing.id);
    if (tabs.size >= 10) throw new Error('Закройте одну из вкладок');
    return remoteTab({ title: `${destination.direct ? 'Трейлер' : 'Трейлеры'} · ${movie.title}`, url: destination.url, kind: 'trailer', movie, embedTrailer: destination.direct });
  },
  open: async value => {
    const url = webUrl(value);
    const existing = [...tabs.values()].find(t => t.url === url);
    if (existing) { activate(existing.id); return existing.id; }
    if (tabs.size >= 10) throw new Error('Открыто 10 вкладок. Закройте одну из них.');
    return remoteTab({ title: new URL(url).hostname, url });
  },
  home: () => { activate(null); },
  tab: id => { if (!tabs.has(id)) throw new Error('Вкладка закрыта'); activate(id); },
  closeTab,
  bounds: rect => {
    if (!rect || !['x', 'y', 'width', 'height'].every(k => Number.isFinite(rect[k]) && rect[k] >= 0 && rect[k] < 20000)) return;
    const next = normalViewBounds(rect);
    if (!next) return;
    viewRect = next; layout();
  },
  conceal: async value => { concealed = Boolean(value); layout(); return null; },
  navigate: (action, address) => {
    if (action === 'external-url') return openExternal(webUrl(address));
    const t = tabs.get(active); if (!t) return;
    if (action === 'back' || action === 'forward') player({ op: action, id: t.id });
    if (action === 'reload') { t.error = ''; player({ op: 'reload', id: t.id }); }
    if (action === 'address') { t.error = ''; t.hostUrl = ''; t.targetUrl = webUrl(address); loadRemote(t); }
    if (action === 'external') {
      const destination = t.kind === 'player' && t.hostUrl && t.movie ? `${SOURCE}/${t.movie.type}/${t.movie.id}/` : t.currentUrl || t.url;
      return openExternal(webUrl(destination));
    }
  },
  watch: async input => {
    let movie = cleanMovie(input);
    const known = knownMovies.get(movie.id);
    if (known) movie = { ...movie, ...known, age: known.age || movie.age, contentWarnings: known.contentWarnings?.length ? known.contentWarnings : movie.contentWarnings };
    if (!movie.poster || /^Кинопоиск · |^Фильм \d+$/.test(movie.title)) { try { movie = (await sourceSearch(String(movie.id))).movies[0] || movie; } catch {} }
    const providers = [...await playersFor(movie.id)];
    if (!providers.length) throw new Error('Источник пока не нашёл плеер. Добавьте фильм в «Ожидаю», чтобы узнать о появлении.');
    const preferred = providers.findIndex(p => p.name.toLowerCase() === state.preferredProvider?.toLowerCase());
    const initial = preferred >= 0 ? preferred : providers.findIndex(p => p.name.toLowerCase() === 'collaps');
    if (initial > 0) providers.unshift(providers.splice(initial, 1)[0]);
    const previous = [...tabs.values()].find(t => t.kind === 'player');
    if (previous) closeTab(previous.id);
    if (tabs.size >= 10) throw new Error('Открыто 10 вкладок. Закройте одну из них.');
    const id = remoteTab({ title: movie.title, url: providers[0].url, kind: 'player', movie, providers });
    const old = state.history.find(m => m.id === movie.id);
    state.history = [{ ...old, ...movie, watchedSeconds: old?.watchedSeconds || 0, openedAt: new Date().toISOString() }, ...state.history.filter(m => m.id !== movie.id)].slice(0, 80);
    emit(); void save();
    return id;
  },
  provider: (provider, translation) => {
    const t = tabs.get(active);
    if (!t || t.kind !== 'player' || !Number.isInteger(provider) || !t.providers[provider]) throw new Error('Плеер не найден');
    const p = t.providers[provider];
    if (!Number.isInteger(translation) || translation < -1 || translation >= p.translations.length) throw new Error('Озвучка не найдена');
    t.provider = provider; t.translation = translation; t.error = ''; t.playback = null; t.probedAt = 0;
    t.targetUrl = translation === -1 ? p.url : p.translations[translation].url;
    t.hostUrl = providerHost(p);
    state.preferredProvider = p.name; void save();
    loadRemote(t); emit();
  },
  favorite: async input => {
    const movie = cleanMovie(input);
    if (state.favorites.some(m => m.id === movie.id)) state.favorites = state.favorites.filter(m => m.id !== movie.id);
    else { if (state.favorites.length >= 500) throw new Error('В коллекции уже 500 фильмов'); state.favorites.unshift(movie); }
    await save(); emit(); feedback(movie, state.favorites.some(m => m.id === movie.id) ? 'Добавлено в коллекцию' : 'Убрано из коллекции');
  },
  addSite: async (name, value) => {
    const url = webUrl(value);
    if (state.sites.length >= 20) throw new Error('Можно сохранить до 20 сайтов');
    if (state.sites.some(s => s.url === url)) throw new Error('Этот сайт уже добавлен');
    state.sites.push({ id: `site-${Date.now()}`, name: String(name || '').trim().slice(0, 50) || new URL(url).hostname, url });
    await save(); emit();
  },
  removeSite: async id => { state.sites = state.sites.filter(s => s.id !== id); await save(); emit(); },
  clearHistory: async () => { state.history = []; await save(); emit(); },
  followRelease: async input => {
    let movie = cleanMovie(input);
    if (state.releases.some(m => m.id === movie.id)) return;
    if (state.releases.length >= 50) throw new Error('В ожидании уже 50 названий');
    try { movie = { ...movie, ...(await sourceSearch(String(movie.id))).movies[0] }; } catch {}
    state.releases.unshift({ ...movie, addedAt: new Date().toISOString(), available: null, unread: false });
    await save(); emit(); feedback(movie, 'Сообщим, когда появится плеер'); checkReleases().catch(() => {});
  },
  unfollowRelease: async id => { const key = movieId(id), movie = state.releases.find(m => m.id === key); state.releases = state.releases.filter(m => m.id !== key); await save(); emit(); if (movie) feedback(movie, 'Больше не отслеживаем'); },
  checkReleases: async () => { await checkReleases(true); return snapshot(); },
  dismissReleaseNotices: async ids => { state.releases = dismissReleaseNotices(state.releases, ids); await save(); emit(); },
  readReleases: async id => {
    const key = id === undefined ? undefined : movieId(id);
    let changed = false;
    for (const item of state.releases) if (item.unread && (key === undefined || key === item.id)) { item.unread = false; changed = true; }
    if (changed) { await save(); emit(); }
  },
  updateProfile: async patch => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(key => !['name', 'avatar'].includes(key))) throw new Error('Некорректные данные профиля');
    state.profile = { name: 'name' in patch ? profileName(patch.name) : state.profile.name, avatar: 'avatar' in patch ? profileAvatar(patch.avatar) : state.profile.avatar };
    await save(); emit();
  },
  theme: async theme => { if (!['light', 'dark'].includes(theme)) throw new Error('Неизвестная тема'); state.theme = theme; saveAppearance(); player({ op: 'theme', theme }); },
  motion: async enabled => { if (typeof enabled !== 'boolean') throw new Error('Некорректное состояние анимаций'); state.motion = enabled; saveAppearance(); },
  glassBackground: async enabled => { if (typeof enabled !== 'boolean') throw new Error('Некорректная настройка фона'); state.glassBackground = enabled; saveAppearance(); },
  sidebar: async collapsed => { if (typeof collapsed !== 'boolean') throw new Error('Некорректный режим панели'); state.sidebarCollapsed = collapsed; await save(); emit(); },
  window: action => {
    if (action === 'fullscreen') toggleFullscreen();
    if (action === 'close') exitApp();
  },
};

function wrap(name) {
  return async (...args) => {
    try { return await handlers[name](...args); }
    catch (error) { console.warn(`kadr.${name} failed:`, error?.message || error); throw new Error(uiText(error?.message || 'Не удалось выполнить действие')); }
  };
}

function installApi() {
  loadState();
  const api = {
    initialTheme: state.theme,
    initialLanguage: language,
    initialLanguageMode: languageMode,
    initialMotion: state.motion,
    initialGlassBackground: state.glassBackground,
    initialSidebarCollapsed: state.sidebarCollapsed,
    onUpdateStatus: () => () => {},
    onShowUpdates: () => () => {},
    onSearchPhase: listener => on('search-phase', listener),
    onWatchFinished: listener => on('watch-finished', listener),
    onFeedback: listener => on('feedback', listener),
    onCommunitySharingEnabled: () => () => {},
    onState: listener => on('state', listener),
    onFocusSearch: listener => on('focus-search', listener),
    onShowReleases: listener => on('show-releases', listener),
  };
  for (const name of Object.keys(handlers)) api[name] = wrap(name);
  window.kadr = api;
  window.__nova.back = () => { void handleBack(); };
  window.__nova.focusSearch = () => send('focus-search');

  player({ op: 'init', probe: VIDEO_PROBE });
  // DOM menus cannot be drawn above the native player view: hide it while one is open.
  const openMenus = new Set();
  window.addEventListener('kadr:select-open', event => {
    const detail = event.detail || {};
    if (detail.open) openMenus.add(detail.id); else openMenus.delete(detail.id);
    const hidden = openMenus.size > 0;
    if (hidden !== menuHidden) { menuHidden = hidden; layout(); }
  });
  setInterval(() => { void pollPlayback(); }, 4000);
  setInterval(() => checkReleases().catch(() => {}), 30 * 60 * 1000);
  setTimeout(() => checkReleases().catch(() => {}), 8000);
  installTvNavigation();
  if (!isAndroid) console.info('NOVA TV host running without the Android bridge (browser preview).');
}

installApi();
