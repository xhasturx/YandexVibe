const ICONS = {
  play: "<svg class='icon-svg filled' viewBox='0 0 24 24' aria-hidden='true'><path d='M8 5v14l11-7z'/></svg>",
  pause: "<svg class='icon-svg filled' viewBox='0 0 24 24' aria-hidden='true'><rect x='7' y='5' width='3.5' height='14' rx='1'/><rect x='13.5' y='5' width='3.5' height='14' rx='1'/></svg>",
  heart: "<svg class='icon-svg' viewBox='0 0 24 24' aria-hidden='true'><path d='M12 20.7C6.4 17 3 13.6 3 9.9 3 7.2 5 5 7.6 5c1.7 0 3.4.9 4.4 2.4C13 5.9 14.7 5 16.4 5 19 5 21 7.2 21 9.9c0 3.7-3.4 7.1-9 10.8z'/></svg>",
  music: "<svg class='cover-icon' viewBox='0 0 24 24' aria-hidden='true'><path d='M9 18V6l10-2v11'/><circle cx='6.5' cy='18' r='2.5'/><circle cx='16.5' cy='15' r='2.5'/></svg>",
  list: "<svg class='cover-icon' viewBox='0 0 24 24' aria-hidden='true'><path d='M9 6h11M9 12h11M9 18h11'/><circle cx='5' cy='6' r='1'/><circle cx='5' cy='12' r='1'/><circle cx='5' cy='18' r='1'/></svg>"
};
const style = document.createElement('style');
style.textContent = '.thumb.has-cover,.cover.has-cover{background-size:cover;background-position:center;color:transparent}';
document.head.appendChild(style);

let queue = [];
let oceanActive = false;
let homeTracks = [];
let homeYandexTracks = [];
let homeSoundCloudTracks = [];
let collectionTracks = [];
let collectionReturnView = 'home';
let searchSeq = 0;
let likedTracks = [];
let userPlaylists = [];
let likedIds = new Set();
let current = -1;
let playing = false;
let uid = null;
let account = null;
let authRequired = true;
let authToken = '';
let searchTimer = null;
let loadSeq = 0;
let whisperAlwaysIds = new Set();
try { whisperAlwaysIds = new Set(JSON.parse(localStorage.getItem('whisperAlwaysIds') || '[]').map(String)); } catch (error) {}
let whisperNeverIds = new Set();
try { whisperNeverIds = new Set(JSON.parse(localStorage.getItem('whisperNeverIds') || '[]').map(String)); } catch (error) {}
let whisperLyricsCache = new Map();
try { Object.entries(JSON.parse(localStorage.getItem('whisperLyricsCacheV3') || '{}')).forEach(function (entry) { if (typeof entry[1] === 'string') whisperLyricsCache.set(String(entry[0]), entry[1]); }); } catch (error) {}
let whisperAnalysisPromises = new Map();
let waveActualLanguageCache = new Map();
try { Object.entries(JSON.parse(localStorage.getItem('waveActualLanguageCache') || '{}')).forEach(function (entry) { waveActualLanguageCache.set(String(entry[0]), String(entry[1])); }); } catch (error) {}

let loadedAudioTrackId = null;
let trackLoading = false;
let consecutiveLoadFailures = 0;
let waveSettingsPromise = null;
let lyricsSeq = 0;
let pendingAlignmentTrackId = '';
let lyricsLoadedTrackId = '';
let lyricsSyncGate = { trackId: '', status: 'idle', promise: null, resolve: null, loadStarted: false, played: false };
let karaokeLines = [];
let karaokeIndex = -1;
let karaokeLastStarted = -1;
let karaokeFrame = null;
let lastFocused = null;
const audio = new Audio();
audio.crossOrigin = 'anonymous';
audio.preload = 'auto';
audio.volume = 0.7;
const AUDIO_QUALITIES = {
  eco: { label: 'Энергосбережение', short: 'ЭКО', description: 'Минимальный поток и минимальный расход интернета.' },
  balance: { label: 'Баланс', short: 'СРЕД', description: 'Средний поток для стабильного прослушивания.' },
  good: { label: 'Хорошее', short: 'HQ', description: 'Оригинальный поток без дополнительной обработки.' },
  premium: { label: 'Превосходная', short: '8D', description: 'Оригинальный поток, сохранённая стереобаза и мягкий объёмный 8D эффект перед слушателем.' }
};
const AUDIO_QUALITY_ORDER = ['eco', 'balance', 'good', 'premium'];
function normalizeAudioQuality(value) { return AUDIO_QUALITIES[value] ? value : 'good'; }
let audioQuality = 'good';
try { audioQuality = normalizeAudioQuality(localStorage.getItem('yandexVibeAudioQuality')); } catch (error) {}
const LYRICS_SYNC_LEAD_SECONDS = 0.045;
function lyricsSyncTime() {
  if (audio.paused || audio.ended) return Math.max(0, audio.currentTime || 0);
  const rate = audio.playbackRate || 1;
  let outputLatency = 0;
  try { if (typeof audioContext !== 'undefined' && audioContext) outputLatency = Number(audioContext.outputLatency || audioContext.baseLatency || 0) || 0; } catch (error) {}
  return Math.max(0, (audio.currentTime || 0) + (LYRICS_SYNC_LEAD_SECONDS - Math.min(0.25, outputLatency)) * rate);
}
function beginLyricsSyncGate(track) {
  const trackId = String(track && track.id || '');
  if (lyricsSyncGate.trackId === trackId && (lyricsSyncGate.status === 'waiting' || lyricsSyncGate.status === 'ready')) return lyricsSyncGate.promise;
  if (lyricsSyncGate.status === 'waiting' && lyricsSyncGate.resolve) lyricsSyncGate.resolve(false);
  const played = lyricsSyncGate.trackId === trackId ? Boolean(lyricsSyncGate.played) : false;
  let resolveGate = null;
  const promise = new Promise(function (resolve) { resolveGate = resolve; });
  const gate = { trackId: trackId, status: 'waiting', promise: promise, resolve: resolveGate, loadStarted: false, played: played, timer: null };
  gate.timer = setTimeout(function () {
    if (lyricsSyncGate !== gate || gate.status !== 'waiting') return;
    gate.status = 'timeout';
    const resolveTimeout = gate.resolve;
    gate.resolve = null;
    const statusEl = document.getElementById('accountStatus');
    if (statusEl) statusEl.textContent = 'запускаю трек, синхронизация продолжится в фоне';
    if (resolveTimeout) resolveTimeout(false);
  }, 18000);
  lyricsSyncGate = gate;
  return promise;
}
function markLyricsSyncGate(trackId, status) {
  const id = String(trackId || '');
  if (!id) return;
  if (lyricsSyncGate.trackId !== id) {
    lyricsSyncGate = { trackId: id, status: status, promise: Promise.resolve(status === 'ready'), resolve: null, loadStarted: true, played: false };
    return;
  }
  if (lyricsSyncGate.status === 'waiting') {
    if (lyricsSyncGate.timer) clearTimeout(lyricsSyncGate.timer);
    lyricsSyncGate.status = status;
    const resolveGate = lyricsSyncGate.resolve;
    lyricsSyncGate.resolve = null;
    if (resolveGate) resolveGate(status === 'ready');
  } else if (status === 'ready') lyricsSyncGate.status = 'ready';
}
function isLyricsSyncWaiting(track) {
  return Boolean(track && lyricsSyncGate.trackId === String(track.id) && lyricsSyncGate.status === 'waiting');
}
function markLyricsPlaybackStarted(trackId) {
  const id = String(trackId || '');
  if (!id) return;
  if (lyricsSyncGate.trackId === id) lyricsSyncGate.played = true;
  else lyricsSyncGate = { trackId: id, status: 'idle', promise: Promise.resolve(true), resolve: null, loadStarted: false, played: true };
}
function ensureLyricsSynchronized(track) {
  if (!track) return Promise.resolve(false);
  const trackId = String(track.id);
  if (lyricsSyncGate.trackId === trackId && (lyricsSyncGate.status === 'ready' || lyricsSyncGate.status === 'timeout' || lyricsSyncGate.played)) return Promise.resolve(true);
  const promise = beginLyricsSyncGate(track);
  if (!lyricsSyncGate.loadStarted) loadLyrics(track).catch(function () { markLyricsSyncGate(trackId, 'failed'); });
  return promise;
}

const trackList = document.getElementById('trackList');
const searchResults = document.getElementById('searchResults');
const favoritesList = document.getElementById('favoritesList');
const homeCards = document.getElementById('homeCards');
const libraryCards = document.getElementById('libraryCards');
const playlistCards = document.getElementById('playlistCards');
const searchInput = document.getElementById('searchInput');
if (searchInput) { searchInput.placeholder = 'Поиск в Яндекс Музыке и SoundCloud'; searchInput.setAttribute('aria-label', 'Поиск в Яндекс Музыке и SoundCloud'); }
const playBtn = document.getElementById('playBtn');
const progress = document.getElementById('progress');
const elapsed = document.getElementById('elapsed');
const durationEl = document.getElementById('duration');
const accountStatus = document.getElementById('accountStatus');
const tokenStatus = document.getElementById('tokenStatus');
const modal = document.getElementById('settingsModal');
const modalClose = document.getElementById('modalClose');
const logoutButton = document.getElementById('logoutButton');
const yandexIdButton = document.getElementById('yandexIdLogin');
const lyricsPanel = document.getElementById('lyricsPanel');
const karaokeOverlay = document.getElementById('karaokeOverlay');
const karaokeLinesEl = document.getElementById('karaokeLines');
const karaokeEq = document.getElementById('karaokeEq');

function token() { return authToken; }
function isReal() { return Boolean(window.desktopAPI && token() && uid && !authRequired); }
async function api(path, method, body) {
  const response = await window.desktopAPI.request(token(), path, method || 'GET', body || null);
  if (!response.ok) throw new Error('API ' + response.status);
  return response.data.result;
}
async function persistAuth() {
  if (!authToken) return false;
  localStorage.removeItem('yandexMusicToken');
  if (!window.desktopAPI || !window.desktopAPI.saveAuth) return false;
  try {
    await window.desktopAPI.saveAuth({ token: authToken, account: account ? { uid: account.uid || null, login: account.login || null, displayName: account.displayName || null } : null });
    return true;
  } catch (error) {
    return false;
  }
}
async function loadStoredAuth() {
  const legacyToken = localStorage.getItem('yandexMusicToken') || '';
  localStorage.removeItem('yandexMusicToken');
  if (!window.desktopAPI || !window.desktopAPI.loadAuth) {
    authToken = '';
    return;
  }
  try {
    const stored = await window.desktopAPI.loadAuth();
    if (stored && stored.token) {
      authToken = stored.token;
    } else if (legacyToken) {
      authToken = legacyToken;
      if (!await persistAuth()) authToken = '';
    }
  } catch (error) {
    authToken = '';
  }
}
function formatTime(seconds) {
  const value = Math.max(0, Math.floor(seconds || 0));
  return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0');
}
function paintRange(input) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const value = Number(input.value || 0);
  const percent = max > min ? ((value - min) * 100 / (max - min)) : 0;
  input.style.setProperty('--fill', Math.max(0, Math.min(100, percent)) + '%');
}
function showView(id) {
  document.querySelectorAll('.view').forEach(function (view) { view.classList.toggle('active', view.id === id); });
  document.querySelectorAll('.nav').forEach(function (btn) {
    const active = btn.dataset.target === id;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  const main = document.querySelector('main');
  if (main) main.scrollTop = 0;
  const fallbacks = { library: ['libraryCards', 'Загружаю библиотеку…'], favorites: ['favoritesList', 'Загружаю любимые треки…'], playlists: ['playlistCards', 'Загружаю плейлисты…'] };
  const fallback = fallbacks[id];
  if (fallback) {
    const box = document.getElementById(fallback[0]);
    if (box && !box.children.length && !box.textContent.trim()) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = fallback[1];
      box.appendChild(empty);
    }
  }
  try { requestAnimationFrame(updateNavIndicator); } catch (error) {}
  if (id === 'soundcloud') loadSoundCloudCatalog();
}
document.querySelectorAll('.nav').forEach(function (btn) { btn.addEventListener('click', function () { showView(btn.dataset.target); }); });
document.querySelectorAll('[data-goto]').forEach(function (btn) { btn.addEventListener('click', function () { showView(btn.dataset.goto); }); });
document.querySelectorAll('.chip').forEach(function (chip) {
  chip.addEventListener('click', function () {
    document.querySelectorAll('.chip').forEach(function (item) { item.classList.toggle('active', item === chip); });
  });
});
function coverUrl(uri, size) {
  if (!uri) return '';
  const value = String(uri);
  if (value.indexOf('http') === 0) return value;
  return 'https://' + value.replace('%%', size || '400x400');
}
function trackFromApi(track) {
  if (!track || !track.id) return null;
  const album = track.albums && track.albums.length ? track.albums[0] : null;
  const fullId = String(track.id) + (album ? ':' + album.id : '');
  return {
    id: track.id,
    fullId: fullId,
    title: track.title || 'Без названия',
    artist: (track.artists || []).map(function (artist) { return artist.name; }).filter(Boolean).join(', ') || 'Неизвестный артист',
    artists: (track.artists || []).filter(function (artist) { return artist && artist.name; }).map(function (artist) { return { id: artist.id || null, name: artist.name, cover: coverUrl(artist.cover && artist.cover.uri) }; }),
    duration: Math.round((track.durationMs || 0) / 1000),
    tag: album ? album.title : 'Яндекс Музыка',
    cover: coverUrl(track.coverUri || (album && album.coverUri)),
    gradient: '--a:#4338ca;--b:#9a3412',
    liked: likedIds.has(fullId) || likedIds.has(String(track.id))
  };
}
function paintCover(element, item) {
  element.textContent = item && item.title ? item.title.charAt(0).toUpperCase() : 'Я';
  if (item && item.cover) {
    element.classList.add('has-cover');
    element.style.cssText = '';
    element.style.backgroundImage = 'url("' + item.cover + '")';
  } else {
    element.classList.remove('has-cover');
    element.style.backgroundImage = '';
    element.style.cssText = item && item.gradient ? item.gradient : '--a:#4338ca;--b:#9a3412';
  }
}
function renderEmpty(container, text) {
  container.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  empty.textContent = text;
  container.appendChild(empty);
}
function renderLoadingCards(container) {
  container.innerHTML = '';
  for (let i = 0; i < 4; i++) {
    const card = document.createElement('div');
    card.className = 'card skeleton-card';
    card.innerHTML = "<div class='cover skeleton'></div><div class='skeleton-line wide'></div><div class='skeleton-line'></div>";
    container.appendChild(card);
  }
}
async function toggleLike(track, element) {
  track.liked = !track.liked;
  if (track.liked) {
    likedIds.add(track.fullId);
    likedIds.add(String(track.id));
    if (!likedTracks.some(function (item) { return item.fullId === track.fullId; })) likedTracks.unshift(track);
  } else {
    likedIds.delete(track.fullId);
    likedIds.delete(String(track.id));
    likedTracks = likedTracks.filter(function (item) { return item.fullId !== track.fullId; });
  }
  if (element) {
    element.classList.toggle('liked', track.liked);
    element.innerHTML = ICONS.heart;
    element.setAttribute('aria-pressed', String(track.liked));
    element.setAttribute('aria-label', (track.liked ? 'Убрать из любимого. ' : 'Добавить в любимое. ') + track.title);
  }
  syncNowLike();
  renderList(favoritesList, likedTracks, 'В разделе «Мне нравится» пока нет треков.');
  if (isReal() && track.fullId) {
    const action = track.liked ? 'add-multiple' : 'remove-multiple';
    try {
      await api('/users/' + uid + '/likes/tracks/' + action, 'POST', 'trackIds=' + encodeURIComponent(track.fullId));
    } catch (error) {
      accountStatus.textContent = 'не удалось обновить любимое';
    }
  }
}
function renderList(container, list, emptyText) {
  container.innerHTML = '';
  if (!list.length) {
    renderEmpty(container, emptyText || 'Здесь пока пусто.');
    return;
  }
  list.forEach(function (track, index) {
    const row = document.createElement('div');
    row.className = 'track';
    row.dataset.title = track.title;
    row.dataset.trackId = String(track.id);
    if (track === queue[current]) row.classList.add('playing');
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'track-action';
    action.setAttribute('aria-label', 'Воспроизвести. ' + track.title + '. ' + track.artist);
    const thumb = document.createElement('span');
    thumb.className = 'thumb';
    paintCover(thumb, track);
    const main = document.createElement('span');
    main.className = 'track-main';
    const title = document.createElement('strong');
    title.textContent = track.title;
    const artist = document.createElement('small');
    artist.textContent = track.artist;
    main.appendChild(title);
    main.appendChild(artist);
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = track.tag || 'Яндекс Музыка';
    const time = document.createElement('span');
    time.textContent = formatTime(track.duration);
    const like = document.createElement('button');
    like.type = 'button';
    like.className = 'like' + (track.liked ? ' liked' : '');
    if (track.source === 'soundcloud') like.style.display = 'none';
    like.innerHTML = ICONS.heart;
    like.setAttribute('aria-pressed', String(track.liked));
    like.setAttribute('aria-label', (track.liked ? 'Убрать из любимого. ' : 'Добавить в любимое. ') + track.title);
    like.addEventListener('click', function (event) { event.stopPropagation(); toggleLike(track, like); });
    action.appendChild(thumb);
    action.appendChild(main);
    action.appendChild(tag);
    action.appendChild(time);
    const artistButton = document.createElement('button');
    artistButton.type = 'button';
    artistButton.className = 'artist-link';
    artistButton.textContent = track.artist;
    artistButton.setAttribute('aria-label', 'Открыть артиста. ' + track.artist);
    artistButton.addEventListener('click', function (event) { event.stopPropagation(); openArtist(track.artists && track.artists[0] ? track.artists[0] : { name: track.artist }); });
    row.appendChild(action);
    row.appendChild(artistButton);
    row.appendChild(like);
    action.addEventListener('click', function () {
      if (list !== queue) queue = list.slice();
      loadTrack(index, true);
    });
    row.addEventListener('click', function (event) {
      if (event.target.closest('button')) return;
      if (list !== queue) queue = list.slice();
      loadTrack(index, true);
    });

    const waveBtn = document.createElement('button');
    waveBtn.type = 'button';
    waveBtn.className = 'track-wave-btn';
    if (track.source === 'soundcloud') waveBtn.style.display = 'none';
    waveBtn.title = 'Запустить Мою волну по этому треку';
    waveBtn.setAttribute('aria-label', 'Вайб-океан по треку. ' + track.title);
    const waveLabel = document.createElement('span');
    waveLabel.className = 'track-wave-label';
    waveLabel.textContent = '✦ Вайб-океан по треку';
    waveBtn.appendChild(waveLabel);
    waveBtn.addEventListener('click', function (event) { event.preventDefault(); event.stopPropagation(); loadWaveByTrack(track); });
    row.insertBefore(waveBtn, row.children[1] || null);
    row.addEventListener('contextmenu', function (event) { event.preventDefault(); event.stopPropagation(); showTrackWaveMenu(event, track); });
    container.appendChild(row);
  });
}
function interleaveTrackLists(first, second) {
  const result = [];
  const seen = new Set();
  function push(track) {
    if (!track) return;
    const key = String(track.source || 'yandex') + ':' + String(track.id);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(track);
  }
  const a = Array.isArray(first) ? first : [];
  const b = Array.isArray(second) ? second : [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) { push(a[i]); push(b[i]); }
  return result;
}
function refreshHomeCatalog() {
  homeTracks = interleaveTrackLists(homeYandexTracks, homeSoundCloudTracks);
  const title = document.getElementById('homeTracksTitle');
  if (title && homeSoundCloudTracks.length) title.textContent = 'Основной каталог · Яндекс Музыка и SoundCloud';
  renderMain();
}
function renderMain() {
  renderList(trackList, homeTracks.length ? homeTracks : queue, 'Треки появятся после загрузки основного каталога.');
  renderList(favoritesList, likedTracks, 'В разделе «Мне нравится» пока нет треков.');
}
function makeCard(data) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'card';
  card.setAttribute('aria-label', data.aria || data.title);
  const cover = document.createElement('div');
  cover.className = 'cover';
  if (data.cover) {
    cover.classList.add('has-cover');
    cover.style.backgroundImage = 'url("' + data.cover + '")';
  } else {
    cover.style.cssText = data.gradient || '--a:#4338ca;--b:#155e75';
    cover.innerHTML = data.icon || ICONS.music;
  }
  const title = document.createElement('h3');
  title.textContent = data.title;
  const meta = document.createElement('p');
  meta.textContent = data.subtitle || 'Яндекс Музыка';
  card.appendChild(cover);
  card.appendChild(title);
  card.appendChild(meta);
  card.addEventListener('click', data.onClick);
  return card;
}
function renderCards(container, cards, emptyText) {
  container.innerHTML = '';
  if (!cards.length) {
    renderEmpty(container, emptyText || 'Карточки появятся после загрузки из Яндекс Музыки.');
    return;
  }
  cards.forEach(function (data) { container.appendChild(makeCard(data)); });
}
function playlistCover(playlist) {
  const cover = playlist.cover || {};
  return coverUrl(cover.uri || cover.ogImage || playlist.ogImage || playlist.coverUri);
}
function playlistCard(playlist) {
  const ownerUid = playlist.owner && playlist.owner.uid ? playlist.owner.uid : uid;
  const count = playlist.trackCount !== undefined ? playlist.trackCount + ' треков' : 'Плейлист Яндекс Музыки';
  return {
    key: 'playlist-' + ownerUid + '-' + playlist.kind,
    title: playlist.title || 'Плейлист',
    subtitle: playlist.description ? count + ' · ' + playlist.description : count,
    cover: playlistCover(playlist),
    icon: ICONS.list,
    aria: 'Открыть плейлист. ' + (playlist.title || 'Плейлист'),
    onClick: function () { loadPlaylist(ownerUid, playlist.kind, playlist.title, playlistCover(playlist), playlist.description || ''); }
  };
}
function albumCard(album) {
  const artists = (album.artists || []).map(function (artist) { return artist.name; }).filter(Boolean).join(', ');
  return {
    key: 'album-' + album.id,
    title: album.title || 'Альбом',
    subtitle: artists || 'Альбом Яндекс Музыки',
    cover: coverUrl(album.coverUri || album.ogImage),
    icon: ICONS.music,
    aria: 'Открыть альбом. ' + (album.title || 'Альбом'),
    onClick: function () { loadAlbum(album.id, album.title, coverUrl(album.coverUri || album.ogImage), artists); }
  };
}
function artistCard(artist) {
  const cover = coverUrl(artist.cover && artist.cover.uri || artist.ogImage);
  const trackCount = artist.counts && artist.counts.tracks ? ' · ' + artist.counts.tracks + ' треков' : '';
  return {
    key: 'artist-' + (artist.id || artist.name),
    title: artist.name || 'Артист',
    subtitle: 'Артист' + trackCount,
    cover: cover,
    icon: ICONS.music,
    aria: 'Открыть артиста. ' + (artist.name || 'Артист'),
    onClick: function () { openArtist({ id: artist.id || null, name: artist.name, cover: cover }); }
  };
}
function renderSearchResults(found) {
  searchResults.innerHTML = '';
  let hasResults = false;
  function section(title) {
    const wrap = document.createElement('section');
    wrap.className = 'search-section';
    const head = document.createElement('div');
    head.className = 'section-head search-section-head';
    const heading = document.createElement('h2');
    heading.textContent = title;
    head.appendChild(heading);
    wrap.appendChild(head);
    searchResults.appendChild(wrap);
    hasResults = true;
    return wrap;
  }
  if (found.artists.length) {
    const wrap = section('Артисты');
    const cards = document.createElement('div');
    cards.className = 'cards';
    found.artists.forEach(function (artist) { cards.appendChild(makeCard(artistCard(artist))); });
    wrap.appendChild(cards);
  }
  if (found.playlists.length) {
    const wrap = section('Плейлисты');
    const cards = document.createElement('div');
    cards.className = 'cards';
    renderCards(cards, found.playlists.map(playlistCard), 'Плейлисты не нашлись.');
    wrap.appendChild(cards);
  }
  if (found.albums.length) {
    const wrap = section('Альбомы');
    const cards = document.createElement('div');
    cards.className = 'cards';
    renderCards(cards, found.albums.map(albumCard), 'Альбомы не нашлись.');
    wrap.appendChild(cards);
  }
  if (found.tracks.length) {
    const wrap = section('Треки');
    const list = document.createElement('div');
    list.className = 'tracks';
    renderList(list, found.tracks, 'Треки не нашлись.');
    wrap.appendChild(list);
  }
  if (!hasResults) renderEmpty(searchResults, 'Ничего не нашлось в Яндекс Музыке. Попробуйте другой запрос.');
}
function showWaitingPlayer() {
  unloadAudio();
  trackLoading = false;
  setPlaying(false);
  document.getElementById('nowTitle').textContent = 'Жду трек ...';
  document.getElementById('nowArtist').textContent = 'Выберите трек';
  paintCover(document.getElementById('nowCover'), null);
  progress.max = 1;
  progress.value = 0;
  paintRange(progress);
  elapsed.textContent = '0:00';
  durationEl.textContent = '0:00';
  document.querySelectorAll('.track.playing').forEach(function (row) { row.classList.remove('playing'); });
  if (typeof syncNowLike === 'function') syncNowLike();
}
function openCollection(options) {
  const active = document.querySelector('.view.active');
  if (active && active.id !== 'collection') collectionReturnView = active.id;
  collectionTracks = (options.tracks || []).filter(Boolean);
  document.getElementById('collectionBadge').textContent = options.badge || 'Подборка';
  document.getElementById('collectionName').textContent = options.title || 'Подборка';
  document.getElementById('collectionMeta').textContent = options.meta || (collectionTracks.length + ' треков · Выберите трек');
  paintCover(document.getElementById('collectionCover'), { title: options.title || 'Я', cover: options.cover || '' });
  renderList(document.getElementById('collectionTrackList'), collectionTracks, 'В этой подборке нет доступных треков.');
  showView('collection');
}
document.getElementById('collectionBack').addEventListener('click', function () { showView(collectionReturnView || 'home'); });
document.getElementById('collectionPlayAll').addEventListener('click', function () {
  if (!collectionTracks.length) return;
  waveActive = false;
  oceanActive = false;
  queue = collectionTracks.slice();
  loadTrack(0, true);
});
function setQueue(tracks, title, autoplay, isWave) {
  waveActive = Boolean(isWave);
  oceanActive = Boolean(isWave && oceanActive);
  queue = tracks.filter(Boolean);
  current = autoplay && queue.length ? 0 : -1;
  if (title) document.getElementById('homeTracksTitle').textContent = title;
  renderMain();
  showView('home');
  if (queue.length && autoplay) loadTrack(0, true);
  else if (queue.length) showWaitingPlayer();
  else {
    showWaitingPlayer();
    renderEmpty(trackList, 'В этой подборке нет доступных треков.');
  }
}
async function loadPlaylist(ownerUid, kind, title, cover, description) {
  if (!isReal()) return openModal();
  try {
    accountStatus.textContent = 'загружаю плейлист';
    const playlist = await api('/users/' + ownerUid + '/playlists/' + kind);
    const tracks = (playlist.tracks || []).map(function (item) { return trackFromApi(item.track || item); }).filter(Boolean);
    const meta = tracks.length + ' треков' + (description || playlist.description ? ' · ' + (description || playlist.description) : ' · Выберите трек');
    openCollection({
      badge: 'Плейлист',
      title: title || playlist.title || 'Плейлист',
      meta: meta,
      cover: cover || playlistCover(playlist),
      tracks: tracks
    });
    accountStatus.textContent = 'подключено';
  } catch (error) {
    accountStatus.textContent = 'не удалось открыть плейлист';
  }
}
async function loadAlbum(albumId, title, cover, subtitle) {
  if (!isReal()) return openModal();
  try {
    accountStatus.textContent = 'загружаю альбом';
    const album = await api('/albums/' + albumId + '/with-tracks');
    let rawTracks = [];
    if (Array.isArray(album.volumes)) album.volumes.forEach(function (volume) { rawTracks = rawTracks.concat(volume); });
    if (!rawTracks.length && Array.isArray(album.tracks)) rawTracks = album.tracks;
    const tracks = rawTracks.map(trackFromApi).filter(Boolean);
    openCollection({
      badge: 'Альбом',
      title: title || album.title || 'Альбом',
      meta: tracks.length + ' треков' + (subtitle ? ' · ' + subtitle : ' · Выберите трек'),
      cover: cover || coverUrl(album.coverUri || album.ogImage),
      tracks: tracks
    });
    accountStatus.textContent = 'подключено';
  } catch (error) {
    accountStatus.textContent = 'не удалось открыть альбом';
  }
}
function syncNowLike() {
  const track = queue[current];
  const button = document.getElementById('nowLike');
  button.classList.toggle('on', Boolean(track && track.liked));
  button.innerHTML = ICONS.heart;
  button.setAttribute('aria-pressed', String(Boolean(track && track.liked)));
  button.setAttribute('aria-label', track && track.liked ? 'Убрать из любимого' : 'Добавить в любимое');
}
const discordToggle = document.getElementById('discordRpcToggle');
const discordStatus = document.getElementById('discordRpcStatus');
let discordEnabled = localStorage.getItem('discordRpcEnabled') !== 'false';
let discordSyncTimer = null;
if (discordToggle) discordToggle.checked = discordEnabled;
function updateDiscordStatusText(connected) {
  if (!discordStatus) return;
  if (!discordEnabled) discordStatus.textContent = 'Discord RPC выключен.';
  else if (connected) discordStatus.textContent = 'Discord подключён. Статус активности «Слушает».';
  else discordStatus.textContent = 'Ожидаю запущенный Discord. Статус будет «Слушает».';
}
function syncDiscordPresence() {
  if (!window.desktopAPI || !window.desktopAPI.updateDiscordPresence) {
    updateDiscordStatusText(false);
    return;
  }
  const track = queue[current];
  if (!discordEnabled || authRequired || !track) {
    if (window.desktopAPI.clearDiscordPresence) window.desktopAPI.clearDiscordPresence().catch(function () {});
    updateDiscordStatusText(false);
    return;
  }
  const duration = audio.duration && isFinite(audio.duration) ? audio.duration : track.duration;
  const position = audio.src && track && loadedAudioTrackId === String(track.id) ? audio.currentTime : 0;
  window.desktopAPI.updateDiscordPresence({
    title: track.title,
    artist: track.artist,
    album: track.tag,
    cover: track.cover,
    trackId: track.id,
    duration: duration,
    position: position,
    playing: playing && !audio.paused
  }).then(function (result) {
    updateDiscordStatusText(Boolean(result && result.connected));
  }).catch(function () {
    updateDiscordStatusText(false);
  });
}
function scheduleDiscordSync() {
  if (discordSyncTimer) clearTimeout(discordSyncTimer);
  discordSyncTimer = setTimeout(function () {
    discordSyncTimer = null;
    syncDiscordPresence();
  }, 650);
}
if (discordToggle) {
  discordToggle.addEventListener('change', function () {
    discordEnabled = discordToggle.checked;
    localStorage.setItem('discordRpcEnabled', String(discordEnabled));
    syncDiscordPresence();
  });
}
if (window.desktopAPI && window.desktopAPI.onDiscordStatus) {
  window.desktopAPI.onDiscordStatus(function (payload) {
    updateDiscordStatusText(Boolean(payload && payload.connected));
  });
}
updateDiscordStatusText(false);

const EQ_BANDS = [
  { freq: 60, label: '60 Гц', type: 'lowshelf' },
  { freq: 230, label: '230 Гц', type: 'peaking' },
  { freq: 910, label: '910 Гц', type: 'peaking' },
  { freq: 3600, label: '3,6 кГц', type: 'peaking' },
  { freq: 14000, label: '14 кГц', type: 'highshelf' }
];
const EQ_PRESETS = {
  flat: { label: 'Ровный', gains: [0, 0, 0, 0, 0] },
  bass: { label: 'Бас', gains: [7, 5, 1, 0, 1] },
  vocal: { label: 'Вокал', gains: [-2, 1, 5, 4, 1] },
  treble: { label: 'Верха', gains: [0, 0, 1, 5, 7] },
  rock: { label: 'Рок', gains: [6, 3, -1, 3, 6] },
  pop: { label: 'Поп', gains: [-1, 3, 4, 2, -1] },
  jazz: { label: 'Джаз', gains: [4, 2, 1, 3, 4] },
  electronic: { label: 'Электроника', gains: [8, 4, 0, 3, 7] }
};
let eqState = { enabled: true, preset: 'flat', gains: [0, 0, 0, 0, 0] };
try {
  const savedEq = JSON.parse(localStorage.getItem('yandexVibeEq') || 'null');
  if (savedEq && Array.isArray(savedEq.gains) && savedEq.gains.length === 5) {
    eqState = {
      enabled: savedEq.enabled !== false,
      preset: savedEq.preset || 'custom',
      gains: savedEq.gains.map(function (value) { return Math.max(-12, Math.min(12, Number(value) || 0)); })
    };
  }
} catch (error) {}
let audioContext = null;
let eqFilters = [];
let eqAnalyser = null;
let eqGain = null;
let eqGraphReady = false;
let eqFreqData = null;
let qualityBass = null;
let qualityPresence = null;
let qualityDryGain = null;
let qualityWetGain = null;
let qualityReverbGain = null;
let qualityPanner = null;
let qualityReverb = null;
let qualityCompressor = null;
let qualityMotionTimer = 0;
let qualitySplitter = null;
let qualityMerger = null;
let qualityWidthGains = [];
let currentVolume = 0.7;
const eqPanel = document.getElementById('eqPanel');
const eqBtn = document.getElementById('eqBtn');
function saveEqState() {
  try { localStorage.setItem('yandexVibeEq', JSON.stringify(eqState)); } catch (error) {}
}
function applyVolume() {
  const maxGain = eqState.enabled ? Math.max(0, Math.max.apply(null, eqState.gains)) : 0;
  const headroom = Math.pow(10, -maxGain / 36);
  if (eqGain && audioContext) {
    eqGain.gain.setTargetAtTime(currentVolume * headroom, audioContext.currentTime, 0.03);
    audio.volume = 1;
  } else {
    audio.volume = currentVolume;
  }
}
function applyEqState(realtime) {
  const toggle = document.getElementById('eqEnabled');
  if (toggle) toggle.checked = eqState.enabled;
  document.querySelectorAll('.eq-preset').forEach(function (button) {
    button.classList.toggle('active', button.dataset.preset === eqState.preset);
  });
  drawEqGraph();
  if (eqBtn) eqBtn.classList.toggle('on', eqState.enabled && eqState.gains.some(function (value) { return Math.abs(value) > 0.01; }));
  if (audioContext) {
    eqFilters.forEach(function (filter, index) {
      filter.gain.cancelScheduledValues(audioContext.currentTime);
      filter.gain.setTargetAtTime(eqState.enabled ? eqState.gains[index] : 0, audioContext.currentTime, realtime ? 0.008 : 0.03);
    });
  }
  applyVolume();
}
function setupAudioQualityGraph() {
  qualityBass = audioContext.createBiquadFilter();
  qualityBass.type = 'lowshelf';
  qualityBass.frequency.value = 180;
  qualityPresence = audioContext.createBiquadFilter();
  qualityPresence.type = 'highshelf';
  qualityPresence.frequency.value = 6800;
  qualityDryGain = audioContext.createGain();
  qualityWetGain = audioContext.createGain();
  qualityReverbGain = audioContext.createGain();
  qualityPanner = audioContext.createPanner();
  qualityPanner.panningModel = 'HRTF';
  qualityPanner.distanceModel = 'inverse';
  qualityPanner.refDistance = 1;
  qualityPanner.maxDistance = 10000;
  qualityPanner.rolloffFactor = 0.10;
  qualityReverb = audioContext.createConvolver();
  const impulseLength = Math.floor(audioContext.sampleRate * 0.95);
  const impulse = audioContext.createBuffer(2, impulseLength, audioContext.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < impulseLength; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / impulseLength, 3.8);
  }
  qualityReverb.buffer = impulse;
  qualityCompressor = audioContext.createDynamicsCompressor();
  qualityCompressor.attack.value = 0.004;
  qualityCompressor.release.value = 0.22;
  eqAnalyser.connect(qualityBass);
  qualityBass.connect(qualityPresence);
  qualityPresence.connect(qualityDryGain);
  qualityDryGain.connect(qualityCompressor);
  qualityPresence.connect(qualityPanner);
  qualityPanner.connect(qualityWetGain);
  qualityWetGain.connect(qualityCompressor);
  qualityPresence.connect(qualityReverb);
  qualityReverb.connect(qualityReverbGain);
  qualityReverbGain.connect(qualityCompressor);
  qualityCompressor.connect(eqGain);
  qualitySplitter = audioContext.createChannelSplitter(2);
  qualityMerger = audioContext.createChannelMerger(2);
  qualityWidthGains = [0, 1, 2, 3].map(function () { const gain = audioContext.createGain(); gain.gain.value = 0; return gain; });
  qualityPresence.connect(qualitySplitter);
  qualitySplitter.connect(qualityWidthGains[0], 0);
  qualityWidthGains[0].connect(qualityMerger, 0, 0);
  qualitySplitter.connect(qualityWidthGains[1], 1);
  qualityWidthGains[1].connect(qualityMerger, 0, 0);
  qualitySplitter.connect(qualityWidthGains[2], 0);
  qualityWidthGains[2].connect(qualityMerger, 0, 1);
  qualitySplitter.connect(qualityWidthGains[3], 1);
  qualityWidthGains[3].connect(qualityMerger, 0, 1);
  qualityMerger.connect(qualityCompressor);
  applyAudioQualitySpatial();
}
function updateAudioQualityMotion() {
  if (!qualityPanner || !audioContext) return;
  const angle = (audio.currentTime || 0) * 0.22;
  const x = Math.sin(angle) * 0.65;
  const z = -1.35 + Math.cos(angle) * 0.18;
  if (qualityPanner.positionX) {
    qualityPanner.positionX.setTargetAtTime(x, audioContext.currentTime, 0.06);
    qualityPanner.positionY.setTargetAtTime(0, audioContext.currentTime, 0.06);
    qualityPanner.positionZ.setTargetAtTime(z, audioContext.currentTime, 0.06);
  } else if (qualityPanner.setPosition) qualityPanner.setPosition(x, 0, z);
}
function applyAudioQualitySpatial() {
  if (!audioContext || !qualityDryGain) return;
  const premium = audioQuality === 'premium';
  const now = audioContext.currentTime;
  const set = function (param, value) { param.cancelScheduledValues(now); param.setTargetAtTime(value, now, 0.08); };
  set(qualityDryGain.gain, premium ? 0.96 : 1);
  set(qualityWetGain.gain, premium ? 0.16 : 0);
  set(qualityReverbGain.gain, premium ? 0.025 : 0);
  set(qualityPresence.gain, premium ? 1.1 : 0);
  set(qualityBass.gain, premium ? 0.6 : 0);
  const width = premium ? 0.10 : 0;
  qualityWidthGains.forEach(function (gain, index) { set(gain.gain, index === 1 || index === 2 ? -width : width); });
  qualityCompressor.threshold.value = premium ? -12 : 0;
  qualityCompressor.knee.value = premium ? 24 : 0;
  qualityCompressor.ratio.value = premium ? 2 : 1;
  if (premium && !qualityMotionTimer) qualityMotionTimer = setInterval(updateAudioQualityMotion, 50);
  if (!premium && qualityMotionTimer) { clearInterval(qualityMotionTimer); qualityMotionTimer = 0; }
  updateAudioQualityMotion();
}
function audioQualityStreamTier(value) { return value === 'premium' ? 'good' : value; }
async function reloadCurrentTrackForAudioQuality() {
  const track = queue[current];
  if (!track || !audio.src || loadedAudioTrackId !== String(track.id) || !window.desktopAPI) return;
  const position = audio.currentTime || 0;
  const wasPlaying = !audio.paused && !audio.ended;
  accountStatus.textContent = 'переключаю качество звука';
  const url = await withTimeout(window.desktopAPI.getStreamUrl(token(), track, audioQuality), track.source === 'soundcloud' ? 90000 : 10000);
  if (queue[current] !== track) return;
  const ready = new Promise(function (resolve) { let done = false; const finish = function () { if (!done) { done = true; resolve(); } }; audio.addEventListener('loadedmetadata', finish, { once: true }); setTimeout(finish, 8000); });
  audio.src = url;
  loadedAudioTrackId = String(track.id);
  await ready;
  try { audio.currentTime = Math.min(position, isFinite(audio.duration) && audio.duration > 0 ? audio.duration : position); } catch (error) {}
  ensureAudioGraph();
  applyAudioQualitySpatial();
  if (wasPlaying) await audio.play();
  setPlaying(wasPlaying);
}
async function setAudioQuality(next) {
  const value = normalizeAudioQuality(next);
  const previous = audioQuality;
  audioQuality = value;
  try { localStorage.setItem('yandexVibeAudioQuality', value); } catch (error) {}
  syncAudioQualityUi();
  applyAudioQualitySpatial();
  if (audioQualityStreamTier(previous) !== audioQualityStreamTier(value)) {
    try { await reloadCurrentTrackForAudioQuality(); } catch (error) { accountStatus.textContent = 'Качество сохранено и применится со следующего трека'; return; }
  }
  accountStatus.textContent = 'Качество звука ' + AUDIO_QUALITIES[value].label;
}
function syncAudioQualityUi() {
  const button = document.getElementById('audioQualityBtn');
  const panel = document.getElementById('audioQualityPanel');
  if (button) {
    button.querySelector('span').textContent = AUDIO_QUALITIES[audioQuality].short;
    button.title = 'Качество звука ' + AUDIO_QUALITIES[audioQuality].label;
    button.setAttribute('aria-label', button.title);
    button.classList.toggle('premium', audioQuality === 'premium');
    button.classList.toggle('on', audioQuality !== 'good');
  }
  if (panel) panel.querySelectorAll('[data-audio-quality]').forEach(function (option) { const active = option.dataset.audioQuality === audioQuality; option.classList.toggle('active', active); option.setAttribute('aria-pressed', String(active)); });
}
function createAudioQualityUi() {
  const volume = document.querySelector('.volume');
  if (!volume || document.getElementById('audioQualityBtn')) return;
  const style = document.createElement('style');
  style.id = 'audioQualityStyles';
  style.textContent = [
    '.volume { gap: 8px; }',
    '.volume input { max-width: 104px; }',
    '.aq-btn { min-width: 50px; height: 36px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--border); background: rgba(255,255,255,.06); color: var(--muted); font-size: 11px; font-weight: 900; letter-spacing: .06em; display: inline-flex; align-items: center; justify-content: center; }',
    '.aq-btn:hover { color: #fff; background: rgba(255,255,255,.12); transform: translateY(-1px); }',
    '.aq-btn.premium { background: linear-gradient(135deg, var(--accent-hover), var(--accent)); border-color: transparent; color: #17172b; box-shadow: 0 8px 24px rgba(255,204,0,.28); }',
    'body[data-theme=sync] .aq-btn.premium { color: #fff; box-shadow: 0 8px 24px rgba(230,33,23,.34); }',
    '.aq-panel { position: fixed; left: 0; bottom: 116px; width: 318px; max-width: calc(100vw - 32px); padding: 16px; border-radius: 22px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); box-shadow: var(--shadow), inset 0 1px 0 rgba(255,255,255,.08); opacity: 0; transform: translateY(8px) scale(.98); pointer-events: none; transition: opacity .2s ease, transform .24s var(--spring); z-index: 90; text-align: left; }',
    '.aq-panel.open { opacity: 1; transform: translateY(0) scale(1); pointer-events: auto; }',
    '.aq-panel h3 { margin: 0; font-size: 16px; letter-spacing: -.02em; }',
    '.aq-panel p { margin: 5px 0 13px; color: var(--muted); font-size: 12.5px; line-height: 1.4; }',
    '.aq-options { display: grid; gap: 8px; }',
    '.aq-option { width: 100%; display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; padding: 11px 12px; border-radius: 16px; border: 1px solid var(--border); background: rgba(255,255,255,.045); color: var(--text); text-align: left; }',
    '.aq-option:hover { background: rgba(255,255,255,.09); transform: translateY(-1px); }',
    '.aq-option strong { font-size: 13.5px; }',
    '.aq-option small { grid-column: 1; color: var(--muted); font-size: 12px; line-height: 1.35; }',
    '.aq-option i { grid-row: 1 / span 2; align-self: center; width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font-style: normal; font-weight: 900; color: transparent; border: 1px solid var(--border); }',
    '.aq-option.active { border-color: var(--accent); background: rgba(255,204,0,.13); }',
    '.aq-option.active i { background: var(--accent); border-color: transparent; color: #17172b; }',
    'body[data-theme=sync] .aq-option.active { background: rgba(230,33,23,.15); }',
    'body[data-theme=sync] .aq-option.active i { color: #fff; }',
    'body[data-theme=apple] .aq-panel { background: rgba(28,28,34,.94); backdrop-filter: blur(24px) saturate(160%); }',
    'body[data-theme=happynw] .aq-panel { background: rgba(3,20,12,.97); border-color: rgba(255,255,255,.16); }',
    'body[data-theme=minimal] .aq-panel { background: #111; border-color: rgba(255,255,255,.18); }'
  ].join(String.fromCharCode(10));
  document.head.appendChild(style);
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'audioQualityBtn';
  button.className = 'aq-btn';
  button.setAttribute('aria-haspopup', 'true');
  button.setAttribute('aria-expanded', 'false');
  button.innerHTML = '<span>HQ</span>';
  const panel = document.createElement('div');
  panel.id = 'audioQualityPanel';
  panel.className = 'aq-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Качество звука');
  const title = document.createElement('h3');
  title.textContent = 'Качество звука';
  const hint = document.createElement('p');
  hint.textContent = 'Режим применяется сразу и сохраняется для следующих треков.';
  const options = document.createElement('div');
  options.className = 'aq-options';
  AUDIO_QUALITY_ORDER.forEach(function (value) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'aq-option';
    option.dataset.audioQuality = value;
    const name = document.createElement('strong');
    name.textContent = AUDIO_QUALITIES[value].label;
    const description = document.createElement('small');
    description.textContent = AUDIO_QUALITIES[value].description;
    const check = document.createElement('i');
    check.textContent = '✓';
    option.appendChild(name);
    option.appendChild(check);
    option.appendChild(description);
    option.addEventListener('click', function (event) { event.stopPropagation(); panel.classList.remove('open'); button.setAttribute('aria-expanded', 'false'); setAudioQuality(value); });
    options.appendChild(option);
  });
  panel.appendChild(title);
  panel.appendChild(hint);
  panel.appendChild(options);
  if (eqBtn && eqBtn.parentNode === volume) volume.insertBefore(button, eqBtn); else volume.insertBefore(button, volume.firstChild);
  document.body.appendChild(panel);
  function positionPanel() { const rect = button.getBoundingClientRect(); const width = panel.offsetWidth || 318; panel.style.left = Math.max(16, Math.min(window.innerWidth - width - 16, rect.right - width)) + 'px'; panel.style.bottom = Math.max(16, window.innerHeight - rect.top + 14) + 'px'; }
  button.addEventListener('click', function (event) { event.stopPropagation(); positionPanel(); const open = panel.classList.toggle('open'); button.setAttribute('aria-expanded', String(open)); });
  panel.addEventListener('click', function (event) { event.stopPropagation(); });
  document.addEventListener('click', function (event) { if (!panel.contains(event.target) && !button.contains(event.target)) { panel.classList.remove('open'); button.setAttribute('aria-expanded', 'false'); } });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape') { panel.classList.remove('open'); button.setAttribute('aria-expanded', 'false'); } });
  window.addEventListener('resize', function () { if (panel.classList.contains('open')) positionPanel(); });
  window.__yandexVibeAudioQuality = { get: function () { return { quality: audioQuality, graphReady: Boolean(qualityDryGain), wet: qualityWetGain ? qualityWetGain.gain.value : 0, options: panel.querySelectorAll('[data-audio-quality]').length }; }, set: setAudioQuality };
  syncAudioQualityUi();
}
createAudioQualityUi();
function ensureAudioGraph() {
  if (eqGraphReady) {
    if (audioContext && audioContext.state === 'suspended') audioContext.resume();
    return true;
  }
  if (!audio.src || audio.src.indexOf('127.0.0.1') === -1) return false;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return false;
    audioContext = new AudioContextClass();
    eqFilters = EQ_BANDS.map(function (band, index) {
      const filter = audioContext.createBiquadFilter();
      filter.type = band.type;
      filter.frequency.value = band.freq;
      filter.Q.value = 1;
      filter.gain.value = eqState.enabled ? eqState.gains[index] : 0;
      return filter;
    });
    eqAnalyser = audioContext.createAnalyser();
    eqAnalyser.fftSize = 512;
    eqAnalyser.smoothingTimeConstant = 0.78;
    eqFreqData = new Uint8Array(eqAnalyser.frequencyBinCount);
    eqGain = audioContext.createGain();
    setupAudioQualityGraph();
    eqGain.connect(audioContext.destination);
    const source = audioContext.createMediaElementSource(audio);
    let node = source;
    eqFilters.forEach(function (filter) { node.connect(filter); node = filter; });
    node.connect(eqAnalyser);
    eqGraphReady = true;
    audio.volume = 1;
    applyEqState();
    if (audioContext.state === 'suspended') audioContext.resume();
    return true;
  } catch (error) {
    return false;
  }
}
function updateEqVisual(timestamp) {
  const bars = Array.from(karaokeEq.children);
  if (!bars.length) return;
  const active = !audio.paused && !audio.ended;
  if (eqAnalyser && eqFreqData && active) {
    eqAnalyser.getByteFrequencyData(eqFreqData);
    const maxBin = Math.min(eqFreqData.length - 1, 190);
    bars.forEach(function (bar, index) {
      const ratio = bars.length > 1 ? index / (bars.length - 1) : 0;
      const bin = Math.max(1, Math.floor(2 * Math.pow(maxBin / 2, ratio)));
      const value = eqFreqData[bin] / 255;
      bar.style.transform = 'scaleY(' + (0.07 + Math.pow(value, 1.35) * 0.93).toFixed(3) + ')';
    });
    return;
  }
  bars.forEach(function (bar, index) {
    const wave = Math.abs(Math.sin((timestamp || 0) / 420 + index * 0.55));
    bar.style.transform = 'scaleY(' + (0.12 + wave * (active ? 0.55 : 0.12)).toFixed(3) + ')';
  });
}
Object.keys(EQ_PRESETS).forEach(function (key) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'eq-preset';
  button.dataset.preset = key;
  button.textContent = EQ_PRESETS[key].label;
  button.addEventListener('click', function () {
    eqState.preset = key;
    eqState.enabled = true;
    animateEqTo(EQ_PRESETS[key].gains);
  });
  document.getElementById('eqPresets').appendChild(button);
});

const eqGraph = document.getElementById('eqGraph');
const eqReadout = document.getElementById('eqReadout');
const EQ_W = 560;
const EQ_H = 320;
const EQ_PAD_X = 48;
const EQ_PAD_TOP = 30;
const EQ_PAD_BOTTOM = 44;
let eqDragIndex = -1;
let eqAnimation = null;
function eqPointX(index) { return EQ_PAD_X + index * (EQ_W - EQ_PAD_X * 2) / (EQ_BANDS.length - 1); }
function eqPointY(gain) { return EQ_PAD_TOP + (12 - gain) / 24 * (EQ_H - EQ_PAD_TOP - EQ_PAD_BOTTOM); }
function eqGainFromY(y) { const gain = 12 - (y - EQ_PAD_TOP) / (EQ_H - EQ_PAD_TOP - EQ_PAD_BOTTOM) * 24; return Math.round(Math.max(-12, Math.min(12, gain)) * 10) / 10; }
function formatEqGain(value) { return (value > 0 ? '+' : '') + value.toFixed(1).replace('.', ',') + ' дБ'; }
function eqSmoothPath(points) {
  let path = 'M ' + points[0].x.toFixed(1) + ' ' + points[0].y.toFixed(1);
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    path += ' C ' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ', ' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
  }
  return path;
}
function drawEqGraph() {
  if (!eqGraph) return;
  const points = EQ_BANDS.map(function (band, index) { return { x: eqPointX(index), y: eqPointY(eqState.gains[index]) }; });
  const bottom = EQ_H - EQ_PAD_BOTTOM;
  let html = '';
  [12, 6, 0, -6, -12].forEach(function (gain) {
    const y = eqPointY(gain);
    html += '<line x1="48" y1="' + y + '" x2="512" y2="' + y + '" stroke="' + (gain === 0 ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.16)') + '" stroke-width="' + (gain === 0 ? 1.6 : 1) + '"' + (gain === 0 ? ' stroke-dasharray="6 6"' : '') + '/>';
    html += '<text x="38" y="' + (y + 4) + '" text-anchor="end" fill="#cbd5e1" font-size="13" font-weight="700">' + (gain > 0 ? '+' : '') + gain + '</text>';
  });
  html += '<text x="38" y="18" text-anchor="end" fill="#94a3b8" font-size="12" font-weight="700">дБ</text>';
  EQ_BANDS.forEach(function (band, index) {
    const x = eqPointX(index);
    html += '<line x1="' + x + '" y1="30" x2="' + x + '" y2="' + bottom + '" stroke="rgba(255,255,255,0.10)"/>';
    html += '<text x="' + x + '" y="' + (EQ_H - 14) + '" text-anchor="middle" fill="#ffffff" font-size="15" font-weight="800">' + band.label + '</text>';
  });
  const line = eqSmoothPath(points);
  html += '<path d="' + line + ' L ' + points[points.length - 1].x + ' ' + bottom + ' L ' + points[0].x + ' ' + bottom + ' Z" fill="rgba(255,204,0,0.18)"/>';
  html += '<path d="' + line + '" fill="none" stroke="#ffd60a" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>';
  points.forEach(function (point, index) {
    const gain = eqState.gains[index];
    const labelY = Math.max(20, Math.min(bottom - 20, gain >= 0 ? point.y - 36 : point.y + 36));
    html += '<circle cx="' + point.x + '" cy="' + point.y + '" r="18" fill="rgba(255,204,0,0.18)"/>';
    html += '<rect x="' + (point.x - 36) + '" y="' + (labelY - 13) + '" width="72" height="26" rx="13" fill="#111827" stroke="rgba(255,255,255,0.35)"/>';
    html += '<text x="' + point.x + '" y="' + (labelY + 4) + '" text-anchor="middle" fill="#ffffff" font-size="13" font-weight="800">' + formatEqGain(gain) + '</text>';
    html += '<circle class="eq-point' + (index === eqDragIndex ? ' active' : '') + '" data-index="' + index + '" cx="' + point.x + '" cy="' + point.y + '" r="' + (index === eqDragIndex ? 13 : 11) + '" fill="#ffd60a" stroke="#0b0b18" stroke-width="3" tabindex="0" role="slider" aria-label="' + EQ_BANDS[index].label + '" aria-valuemin="-12" aria-valuemax="12" aria-valuenow="' + gain + '"/>';
    html += '<circle cx="' + point.x + '" cy="' + point.y + '" r="3.5" fill="#111827" pointer-events="none"/>';
  });
  eqGraph.innerHTML = html;
  if (eqReadout) eqReadout.textContent = EQ_BANDS.map(function (band, index) { return band.label + ' ' + formatEqGain(eqState.gains[index]); }).join(' · ');
}

function setEqGain(index, gain, save) {
  eqState.gains[index] = gain;
  eqState.preset = 'custom';
  eqState.enabled = true;
  ensureAudioGraph();
  applyEqState(true);
  if (save) saveEqState();
}
function eqPointerPosition(event) {
  const rect = eqGraph.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width * EQ_W, y: (event.clientY - rect.top) / rect.height * EQ_H };
}
function updateEqFromPointer(event) {
  if (eqDragIndex < 0) return;
  const pos = eqPointerPosition(event);
  setEqGain(eqDragIndex, eqGainFromY(pos.y), false);
}
if (eqGraph) {
  eqGraph.addEventListener('pointerdown', function (event) {
    const pos = eqPointerPosition(event);
    let nearest = 0;
    let best = Infinity;
    EQ_BANDS.forEach(function (band, index) {
      const distance = Math.abs(eqPointX(index) - pos.x);
      if (distance < best) { best = distance; nearest = index; }
    });
    eqDragIndex = nearest;
    try { eqGraph.setPointerCapture(event.pointerId); } catch (error) {}
    updateEqFromPointer(event);
    event.preventDefault();
  });
  eqGraph.addEventListener('pointermove', updateEqFromPointer);
  const finishEqDrag = function () {
    if (eqDragIndex < 0) return;
    eqDragIndex = -1;
    saveEqState();
    drawEqGraph();
  };
  eqGraph.addEventListener('pointerup', finishEqDrag);
  window.addEventListener('pointermove', updateEqFromPointer);
  window.addEventListener('pointerup', finishEqDrag);
  window.addEventListener('pointercancel', finishEqDrag);
  eqGraph.addEventListener('pointercancel', finishEqDrag);
  eqGraph.addEventListener('keydown', function (event) {
    const index = Number(event.target && event.target.dataset ? event.target.dataset.index : -1);
    if (index < 0 || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const delta = event.key === 'ArrowUp' ? 0.5 : -0.5;
    setEqGain(index, Math.round(Math.max(-12, Math.min(12, eqState.gains[index] + delta)) * 10) / 10, true);
  });
}
function animateEqTo(target) {
  const start = eqState.gains.slice();
  const startedAt = performance.now();
  if (eqAnimation) cancelAnimationFrame(eqAnimation);
  ensureAudioGraph();
  const step = function (now) {
    const progress = Math.min(1, (now - startedAt) / 380);
    const eased = 1 - Math.pow(1 - progress, 3);
    eqState.gains = start.map(function (value, index) { return Math.round((value + (target[index] - value) * eased) * 10) / 10; });
    applyEqState(true);
    if (progress < 1) eqAnimation = requestAnimationFrame(step);
    else { eqAnimation = null; saveEqState(); }
  };
  eqAnimation = requestAnimationFrame(step);
}

function openEqPanel() {
  eqPanel.hidden = false;
  ensureAudioGraph();
  drawEqGraph();
  document.getElementById('eqClose').focus();
}
function closeEqPanel() {
  eqPanel.hidden = true;
  if (eqBtn) eqBtn.focus();
}
if (eqBtn) eqBtn.addEventListener('click', openEqPanel);
document.getElementById('eqClose').addEventListener('click', closeEqPanel);
document.getElementById('eqReset').addEventListener('click', function () {
  eqState.preset = 'flat';
  eqState.enabled = true;
  animateEqTo([0, 0, 0, 0, 0]);
});
document.getElementById('eqEnabled').addEventListener('change', function (event) {
  eqState.enabled = event.target.checked;
  saveEqState();
  applyEqState();
});
eqPanel.addEventListener('click', function (event) { if (event.target === eqPanel) closeEqPanel(); });
document.addEventListener('keydown', function (event) {
  if (event.key === 'Escape' && !eqPanel.hidden) {
    event.preventDefault();
    event.stopImmediatePropagation();
    closeEqPanel();
  }
});
applyEqState();
function setPlaying(value) {
  playing = value;
  playBtn.innerHTML = value ? ICONS.pause : ICONS.play;
  playBtn.setAttribute('aria-label', value ? 'Пауза' : 'Воспроизвести');
  syncDiscordPresence();
}
function pausePlayback() {
  if (!audio.paused) audio.pause();
  setPlaying(false);
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise(function (resolve, reject) { setTimeout(function () { reject(new Error('timeout')); }, ms); })]);
}
function unloadAudio() {
  try { audio.pause(); } catch (error) {}
  audio.removeAttribute('src');
  try { audio.load(); } catch (error) {}
  loadedAudioTrackId = null;
}

function whisperTrackKey(track) {
  return String((track && (track.rawId || track.id)) || '').split(':')[0];
}
function saveWhisperSelections() {
  try {
    localStorage.setItem('whisperAlwaysIds', JSON.stringify(Array.from(whisperAlwaysIds)));
    localStorage.setItem('whisperNeverIds', JSON.stringify(Array.from(whisperNeverIds)));
  } catch (error) {}
}
function shouldWhisperAnalyze(track) {
  if (!track || !appSettings.whisperSelf) return false;
  const key = whisperTrackKey(track);
  if (!key || whisperNeverIds.has(key)) return false;
  if (appSettings.whisperAll) return true;
  return whisperAlwaysIds.has(key);
}
async function analyzeTrackWithWhisper(track) {
  const key = whisperTrackKey(track);
  if (!key) throw new Error('track id missing');
  if (whisperLyricsCache.has(key)) return whisperLyricsCache.get(key);
  if (whisperAnalysisPromises.has(key)) return whisperAnalysisPromises.get(key);
  const job = (async function () {
    if (!window.desktopAPI || !window.desktopAPI.transcribeLyrics || !token()) throw new Error('Whisper unavailable');
    accountStatus.textContent = 'Whisper разбирает трек…';
    const result = await window.desktopAPI.transcribeLyrics(token(), track);
    const text = result && result.text ? result.text : '';
    if (!text) throw new Error('Whisper returned no text');
    whisperLyricsCache.set(key, text);
    try {
      const stored = {};
      Array.from(whisperLyricsCache.entries()).slice(-100).forEach(function (entry) { stored[entry[0]] = entry[1]; });
      localStorage.setItem('whisperLyricsCacheV3', JSON.stringify(stored));
    } catch (error) {}
    const currentTrack = queue[current];
    if (!karaokeOverlay.hidden && currentTrack && whisperTrackKey(currentTrack) === key) loadLyrics(track);
    return text;
  })();
  whisperAnalysisPromises.set(key, job);
  try { return await job; } finally { if (whisperAnalysisPromises.get(key) === job) whisperAnalysisPromises.delete(key); }
}
async function maybeAnalyzeCurrentTrack() {
  const track = queue[current];
  if (!track || trackLoading || !shouldWhisperAnalyze(track) || whisperLyricsCache.has(whisperTrackKey(track))) return;
  const wasPlaying = !audio.paused && loadedAudioTrackId === String(track.id);
  if (wasPlaying) { audio.pause(); setPlaying(false); }
  try {
    await analyzeTrackWithWhisper(track);
    accountStatus.textContent = 'текст Whisper готов';
  } catch (error) {
    accountStatus.textContent = 'Whisper не смог разобрать трек';
  }
  if (wasPlaying && queue[current] === track && audio.src && loadedAudioTrackId === String(track.id)) {
    try {
      await ensureLyricsSynchronized(track);
      if (queue[current] !== track || loadedAudioTrackId !== String(track.id)) return;
      ensureAudioGraph();
      await audio.play();
      setPlaying(true);
      accountStatus.textContent = waveActive ? 'Вайб-океан играет' : 'подключено';
    } catch (error) {}
  }
}
function setWhisperSelection(track, mode) {
  const key = whisperTrackKey(track);
  if (!key) return;
  if (mode === 'always') { whisperAlwaysIds.add(key); whisperNeverIds.delete(key); }
  else if (mode === 'never') { whisperNeverIds.add(key); whisperAlwaysIds.delete(key); }
  else { whisperAlwaysIds.delete(key); whisperNeverIds.delete(key); }
  saveWhisperSelections();
  applyAppSettings();
  const currentTrack = queue[current];
  if (currentTrack && whisperTrackKey(currentTrack) === key) maybeAnalyzeCurrentTrack().catch(function () {});
}
async function loadTrack(index, autoplay) {
  if (!queue.length) return;
  const seq = ++loadSeq;
  const previousTrack = queue[current];
  current = (index + queue.length) % queue.length;
  const track = queue[current];
  if (waveActive && queue.length > current + 10) { try { localStorage.setItem('waveReserveTracks', JSON.stringify(queue.slice(current + 8, current + 28))); localStorage.setItem('waveReserveSettings', [appSettings.waveLanguage, appSettings.waveMood, appSettings.waveDiversity, String(Boolean(appSettings.waveSkipKnown))].join('|')); } catch (error) {} }
  try { handleWaveTrackChange(previousTrack, track); } catch (error) {}
  unloadAudio();
  trackLoading = Boolean(autoplay);
  setPlaying(false);
  document.getElementById('nowTitle').textContent = track.title;
  document.getElementById('nowArtist').textContent = track.artist;
  paintCover(document.getElementById('nowCover'), track);
  progress.max = Math.max(1, track.duration || 1);
  progress.value = 0;
  paintRange(progress);
  elapsed.textContent = '0:00';
  durationEl.textContent = formatTime(track.duration);
  document.querySelectorAll('.track[data-track-id]').forEach(function (row) {
    row.classList.toggle('playing', row.dataset.trackId === String(track.id));
  });
  if (typeof syncNowLike === 'function') syncNowLike();
  if (!autoplay && !karaokeOverlay.hidden) loadLyrics(track);
  if (!autoplay) { trackLoading = false; setPlaying(false); return; }
  if (!track.id || !window.desktopAPI || (track.source !== 'soundcloud' && !token())) {
    trackLoading = false;
    setPlaying(false);
    accountStatus.textContent = 'войдите через Яндекс ID';
    return;
  }
  const lyricsReadyPromise = ensureLyricsSynchronized(track);

  if (waveActive && appSettings.waveLanguage && appSettings.waveLanguage !== 'any') {
    let detectedLanguage = 'unknown';
    try { const metadataLanguage = detectWaveTrackLanguage(null, track); const actualLanguage = track.source === 'soundcloud' ? 'unknown' : await withTimeout(detectActualWaveLanguage(null, track), 2200); detectedLanguage = actualLanguage !== 'unknown' ? actualLanguage : metadataLanguage; if (actualLanguage !== 'unknown') track.actualLanguage = actualLanguage; } catch (error) { detectedLanguage = detectWaveTrackLanguage(null, track); }
    if (seq !== loadSeq) return;
    if (detectedLanguage !== appSettings.waveLanguage && consecutiveLoadFailures < 40) {
      consecutiveLoadFailures++;
      trackLoading = false;
      accountStatus.textContent = 'пропускаю трек не на выбранном языке';
      setTimeout(function () { if (seq === loadSeq && queue[current] === track) nextTrack(true, 'skip'); }, 250);
      return;
    }
  }
  accountStatus.textContent = track.source === 'soundcloud' ? 'готовлю трек SoundCloud, первый запуск может занять несколько секунд' : 'загружаю трек';
  try {
    let url = null;
    let lastError = null;
    for (let attempt = 0; attempt < 2 && !url; attempt++) {
      try {
        url = await withTimeout(window.desktopAPI.getStreamUrl(token(), track, audioQuality), track.source === 'soundcloud' ? 90000 : 10000);
        if (!url || typeof url !== 'string') throw new Error('empty stream url');
      } catch (error) {
        lastError = error;
        url = null;
        if (seq !== loadSeq) return;
        if (attempt === 0) await new Promise(function (resolve) { setTimeout(resolve, 600); });
      }
    }
    if (seq !== loadSeq) return;
    if (!url) throw lastError || new Error('stream unavailable');
    audio.src = url;
    loadedAudioTrackId = String(track.id);
    ensureAudioGraph();
    if (typeof audioContext !== 'undefined' && audioContext && audioContext.state === 'suspended') { try { await audioContext.resume(); } catch (error) {} }
    if (isLyricsSyncWaiting(track)) accountStatus.textContent = 'синхронизирую текст с треком, запуск после готовности';
    await (track.source === 'soundcloud' ? Promise.race([lyricsReadyPromise, new Promise(function (resolve) { setTimeout(resolve, 3000); })]) : lyricsReadyPromise);
    if (seq !== loadSeq) {
      if (loadedAudioTrackId === String(track.id)) unloadAudio();
      return;
    }
    await withTimeout(audio.play(), track.source === 'soundcloud' ? 25000 : 12000);
    if (seq !== loadSeq) {
      if (loadedAudioTrackId === String(track.id)) unloadAudio();
      return;
    }
    trackLoading = false;
    consecutiveLoadFailures = 0;
    setPlaying(true);
    try { const upcoming = queue.slice(current + 1, current + 4).find(function (item) { return item && item.source === 'soundcloud'; }); if (upcoming && window.desktopAPI && window.desktopAPI.getStreamUrl) window.desktopAPI.getStreamUrl(token(), upcoming, audioQuality).catch(function () {}); } catch (error) {}
    accountStatus.textContent = waveActive ? 'Вайб-океан играет' : 'подключено';
  } catch (error) {
    if (seq !== loadSeq) return;
    unloadAudio();
    trackLoading = false;
    setPlaying(false);
    consecutiveLoadFailures++;
    accountStatus.textContent = track.source === 'soundcloud' ? 'не удалось включить трек SoundCloud, нажми на него ещё раз' : 'не удалось включить трек';
    if (autoplay && queue.length > 1 && consecutiveLoadFailures <= 8) {
      setTimeout(function () {
        if (seq === loadSeq && queue[current] === track) nextTrack(true, 'skip');
      }, 700);
    }
  }
}

function nextTrackLegacy(autoplay) {
  if (!queue.length) return;
  const shuffle = document.getElementById('shuffleBtn').classList.contains('on');
  let next = current + 1;
  if (shuffle && queue.length > 1) {
    do { next = Math.floor(Math.random() * queue.length); } while (next === current);
  }
  loadTrack(next, autoplay !== false);
}

playBtn.addEventListener('click', async function () {
  if (authRequired) return openModal();
  if (!queue.length || trackLoading) return;
  if (playing) pausePlayback();
  else if (audio.src && queue[current] && loadedAudioTrackId === String(queue[current].id)) {
    const track = queue[current];
    const seq = loadSeq;
    trackLoading = true;
    if (isLyricsSyncWaiting(track) || lyricsSyncGate.trackId !== String(track.id) || lyricsSyncGate.status !== 'ready') accountStatus.textContent = 'синхронизирую текст с треком, запуск после готовности';
    await ensureLyricsSynchronized(track);
    if (seq !== loadSeq || queue[current] !== track || loadedAudioTrackId !== String(track.id)) { trackLoading = false; return; }
    trackLoading = false;
    ensureAudioGraph();
    audio.play().catch(function () {});
  }
  else loadTrack(current >= 0 ? current : 0, true);
});

document.getElementById('nextBtn').addEventListener('click', function () { nextTrack(true); });
document.getElementById('prevBtn').addEventListener('click', function () {
  if (audio.src && queue[current] && loadedAudioTrackId === String(queue[current].id) && audio.currentTime > 4) { audio.currentTime = 0; return; }
  if (queue.length) loadTrack(current - 1, true);
});
document.querySelectorAll('.toggle').forEach(function (btn) {
  btn.addEventListener('click', function () {
    btn.classList.toggle('on');
    btn.setAttribute('aria-pressed', String(btn.classList.contains('on')));
  });
});
progress.addEventListener('input', function () {
  elapsed.textContent = formatTime(Number(progress.value));
  paintRange(progress);
  if (audio.src && queue[current] && loadedAudioTrackId === String(queue[current].id)) audio.currentTime = Number(progress.value);
  scheduleDiscordSync();
});
document.getElementById('volume').addEventListener('input', function (event) {
  currentVolume = Number(event.target.value) / 100;
  applyVolume();
  paintRange(event.target);
});
audio.addEventListener('play', function () { if (queue[current] && loadedAudioTrackId === String(queue[current].id)) setPlaying(true); });
audio.addEventListener('pause', function () { if (!audio.ended) setPlaying(false); });
audio.addEventListener('seeked', scheduleDiscordSync);
audio.addEventListener('timeupdate', function () {
  progress.value = Math.floor(audio.currentTime);
  elapsed.textContent = formatTime(audio.currentTime);
  if (audio.duration && isFinite(audio.duration)) {
    progress.max = Math.floor(audio.duration);
    durationEl.textContent = formatTime(audio.duration);
  }
  paintRange(progress);
});
audio.addEventListener('ended', function () {
  if (document.getElementById('repeatBtn').classList.contains('on')) loadTrack(current, true);
  else { try { waveFinishType = 'trackFinished'; } catch (error) {} nextTrack(true, 'trackFinished'); }
});
document.getElementById('nowLike').addEventListener('click', function () {
  if (queue[current]) toggleLike(queue[current], null);
});
async function loadWaveLegacy() {
  if (!isReal()) return openModal();
  showView('home');
  try {
    accountStatus.textContent = 'загружаю Мою волну';
    const result = await api('/rotor/station/user:onyourwave/tracks');
    const sequence = result.sequence || result.tracks || [];
    const tracks = sequence.map(function (item) { return trackFromApi(item.track || item); }).filter(Boolean);
    if (!tracks.length) throw new Error('empty wave');
    setQueue(tracks, 'Моя волна', true);
    accountStatus.textContent = 'подключено';
  } catch (error) {
    accountStatus.textContent = 'подключено';
    if (queue.length) loadTrack(Math.floor(Math.random() * queue.length), true);
  }
}
document.querySelectorAll('.wave-play').forEach(function (btn) { btn.addEventListener('click', loadWave); });
let soundcloudCatalogLoaded = false;
let soundcloudCatalogSeq = 0;
async function loadSoundCloudCatalog(query, force) {
  const list = document.getElementById('soundcloudList');
  const status = document.getElementById('soundcloudStatus');
  if (!list || !window.desktopAPI || !window.desktopAPI.soundcloudCatalog) return;
  if (soundcloudCatalogLoaded && !force && !query) return;
  const seq = ++soundcloudCatalogSeq;
  if (status) status.textContent = 'Загружаю каталог SoundCloud…';
  renderEmpty(list, 'Загружаю треки SoundCloud…');
  try {
    const tracks = await window.desktopAPI.soundcloudCatalog(query || '');
    if (seq !== soundcloudCatalogSeq) return;
    soundcloudCatalogLoaded = true;
    renderList(list, Array.isArray(tracks) ? tracks : [], 'В каталоге SoundCloud ничего не нашлось.');
    if (status) status.textContent = tracks && tracks.length ? 'SoundCloud · ' + tracks.length + ' треков' : '';
  } catch (error) {
    if (seq !== soundcloudCatalogSeq) return;
    renderEmpty(list, 'Не удалось загрузить каталог SoundCloud.');
    if (status) status.textContent = 'Проверьте подключение и попробуйте ещё раз.';
  }
}
document.getElementById('soundcloudSearchBtn').addEventListener('click', function () { loadSoundCloudCatalog(document.getElementById('soundcloudSearch').value.trim(), true); });
document.getElementById('soundcloudSearch').addEventListener('keydown', function (event) { if (event.key === 'Enter') loadSoundCloudCatalog(event.target.value.trim(), true); });
document.querySelectorAll('[data-sc-query]').forEach(function (button) { button.addEventListener('click', function () { document.getElementById('soundcloudSearch').value = button.dataset.scQuery; loadSoundCloudCatalog(button.dataset.scQuery, true); }); });
async function runSearch() {
  const query = searchInput.value.trim();
  const seq = ++searchSeq;
  const soundcloudPromise = query && window.desktopAPI && window.desktopAPI.soundcloudCatalog ? window.desktopAPI.soundcloudCatalog(query).catch(function () { return []; }) : Promise.resolve([]);
  if (!isReal()) return openModal();
  if (!query) {
    renderEmpty(searchResults, 'Введите запрос, чтобы найти треки, артистов, плейлисты и альбомы.');
    return;
  }
  renderEmpty(searchResults, 'Ищу в Яндекс Музыке…');
  const types = [['tracks', 'track'], ['artists', 'artist'], ['playlists', 'playlist'], ['albums', 'album']];
  try {
    const settled = await Promise.allSettled(types.map(function (item) {
      return api('/search?text=' + encodeURIComponent(query) + '&type=' + item[1] + '&page=0');
    }));
    if (seq !== searchSeq || query !== searchInput.value.trim()) return;
    if (settled.every(function (result) { return result.status === 'rejected'; })) throw new Error('search unavailable');
    function bucket(index, key) {
      const data = settled[index].status === 'fulfilled' ? settled[index].value : null;
      const section = data && data[key];
      return section && Array.isArray(section.results) ? section.results : [];
    }
    const yandexTracks = bucket(0, 'tracks').map(function (item) { return trackFromApi(item.track || item); }).filter(Boolean);
    const soundcloudTracks = await soundcloudPromise;
    if (seq !== searchSeq) return;
    renderSearchResults({
      tracks: interleaveTrackLists(yandexTracks, soundcloudTracks),
      artists: bucket(1, 'artists').map(function (item) { return item.artist || item; }).filter(function (artist) { return artist && artist.name; }).slice(0, 8),
      playlists: bucket(2, 'playlists').map(function (item) { return item.playlist || item; }).filter(function (playlist) { return playlist && playlist.kind !== undefined; }).slice(0, 8),
      albums: bucket(3, 'albums').map(function (item) { return item.album || item; }).filter(function (album) { return album && album.id; }).slice(0, 8)
    });
  } catch (error) {
    if (seq === searchSeq) renderEmpty(searchResults, 'Поиск временно недоступен. Проверьте подключение и попробуйте ещё раз.');
  }
}
searchInput.addEventListener('input', function () {
  showView('search');
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 350);
});
async function fetchTracks(ids) {
  if (!ids.length) return [];
  const tracks = [];
  for (let start = 0; start < ids.length; start += 100) {
    const batch = ids.slice(start, start + 100);
    let loaded = [];
    try {
      const body = batch.map(function (id) { return 'track-ids=' + encodeURIComponent(id); }).join('&');
      const result = await api('/tracks', 'POST', body);
      if (Array.isArray(result) && result.length) loaded = result.map(trackFromApi).filter(Boolean);
    } catch (error) {}
    if (!loaded.length) {
      for (let i = 0; i < batch.length; i += 10) {
        const part = batch.slice(i, i + 10);
        const results = await Promise.allSettled(part.map(function (id) { return api('/tracks/' + encodeURIComponent(id)); }));
        results.forEach(function (result) {
          if (result.status === 'fulfilled' && Array.isArray(result.value) && result.value.length) {
            const track = trackFromApi(result.value[0]);
            if (track) loaded.push(track);
          }
        });
      }
    }
    loaded.forEach(function (track) { tracks.push(track); });
  }
  return tracks;
}
async function loadLiked() {
  const liked = await api('/users/' + uid + '/likes/tracks');
  const items = liked && liked.library && liked.library.tracks ? liked.library.tracks : [];
  likedIds = new Set();
  items.forEach(function (item) {
    likedIds.add(String(item.id));
    if (item.albumId) likedIds.add(String(item.id) + ':' + item.albumId);
  });
  const ids = items.slice(0, 1000).map(function (item) { return String(item.id) + (item.albumId ? ':' + item.albumId : ''); });
  likedTracks = await fetchTracks(ids);
  likedTracks.forEach(function (track) { track.liked = true; });
  return items.length;
}
async function loadUserPlaylists() {
  const playlists = await api('/users/' + uid + '/playlists/list');
  userPlaylists = Array.isArray(playlists) ? playlists : [];
  return userPlaylists;
}
function entityCard(entity) {
  const data = entity.data || entity;
  const type = String(entity.type || '').toLowerCase();
  if (data.playlist) return playlistCard(data.playlist);
  if (data.album) return albumCard(data.album);
  if (type.indexOf('playlist') !== -1 || (data.kind !== undefined && data.owner)) return playlistCard(data);
  if (type.indexOf('album') !== -1 || (data.artists && data.coverUri && data.trackCount !== undefined)) return albumCard(data);
  return null;
}
function entityTrack(entity) {
  const data = entity.data || entity;
  const type = String(entity.type || '').toLowerCase();
  if (data.track) return trackFromApi(data.track);
  if (type.indexOf('track') !== -1 && data.artists) return trackFromApi(data);
  return null;
}
async function loadLanding() {
  const result = await api('/landing3?blocks=personal-playlists,promotions,new-releases,new-playlists,mixes,chart,albums,playlists');
  const blocks = result && Array.isArray(result.blocks) ? result.blocks : [];
  const cards = [];
  const tracks = [];
  blocks.forEach(function (block) {
    const entities = block.entities || (block.data && block.data.entities) || [];
    entities.forEach(function (entity) {
      const track = entityTrack(entity);
      if (track) tracks.push(track);
      const card = entityCard(entity);
      if (card) cards.push(card);
    });
  });
  return { cards: cards, tracks: tracks };
}
async function loadChart() {
  const result = await api('/chart');
  const chart = result && result.chart ? result.chart : result;
  const items = chart && Array.isArray(chart.tracks) ? chart.tracks : [];
  return items.map(function (item) { return trackFromApi(item.track || item); }).filter(Boolean);
}
function dedupeCards(cards) {
  const seen = new Set();
  return cards.filter(function (card) {
    const key = card.key || card.title;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function renderLibrary(likedCount) {
  const cards = [{
    key: 'liked',
    title: 'Мне нравится',
    subtitle: likedCount + ' треков из Яндекс Музыки',
    cover: likedTracks.length ? likedTracks[0].cover : '',
    gradient: '--a:#be185d;--b:#9a3412',
    icon: ICONS.heart,
    aria: 'Открыть любимые треки',
    onClick: function () { showView('favorites'); }
  }].concat(userPlaylists.map(playlistCard));
  renderCards(libraryCards, dedupeCards(cards).slice(0, 8), 'В библиотеке пока нет карточек.');
  renderCards(playlistCards, userPlaylists.map(playlistCard), 'У аккаунта пока нет личных плейлистов.');
}
async function loadHomeData() {
  renderLoadingCards(homeCards);
  renderLoadingCards(libraryCards);
  renderLoadingCards(playlistCards);
  renderEmpty(trackList, 'Загружаю основной каталог…');
  const soundcloudPromise = window.desktopAPI && window.desktopAPI.soundcloudCatalog ? window.desktopAPI.soundcloudCatalog('').catch(function () { return []; }) : Promise.resolve([]);
  let likedCount = 0;
  try { likedCount = await loadLiked(); } catch (error) {}
  const settled = await Promise.allSettled([loadUserPlaylists(), loadLanding(), loadChart()]);
  const landing = settled[1].status === 'fulfilled' ? settled[1].value : { cards: [], tracks: [] };
  const chartTracks = settled[2].status === 'fulfilled' ? settled[2].value : [];
  const cards = dedupeCards(landing.cards.concat(userPlaylists.map(playlistCard))).slice(0, 8);
  renderCards(homeCards, cards, 'Подборки Яндекс Музыки временно недоступны.');
  renderLibrary(likedCount);
  if (chartTracks.length) {
    homeYandexTracks = chartTracks;
    document.getElementById('homeTracksTitle').textContent = 'Чарт Яндекс Музыки';
  } else if (landing.tracks.length) {
    homeYandexTracks = landing.tracks;
    document.getElementById('homeTracksTitle').textContent = 'Треки из Яндекс Музыки';
  } else if (likedTracks.length) {
    homeYandexTracks = likedTracks;
    document.getElementById('homeTracksTitle').textContent = 'Любимые треки';
  } else {
    homeYandexTracks = [];
  }
  if (!queue.length || current < 0) showWaitingPlayer();
  refreshHomeCatalog();
  soundcloudPromise.then(function (tracks) { homeSoundCloudTracks = Array.isArray(tracks) ? tracks : []; refreshHomeCatalog(); });
  renderEmpty(searchResults, 'Введите запрос, чтобы найти треки, артистов, плейлисты и альбомы.');
}

function parseLyrics(raw, track) {
  const NL = String.fromCharCode(10);
  const timed = [];
  const plain = [];
  let lrcOffset = 0;
  String(raw || '').split(String.fromCharCode(13)).join('').split(NL).forEach(function (rawLine) {
    const line = rawLine.trim();
    if (!line) {
      if (plain.length && plain[plain.length - 1].text) plain.push({ text: '', gap: true });
      return;
    }
    const offsetMatch = line.match(/^\[offset:\s*([+-]?\d+)\]$/i);
    if (offsetMatch) {
      lrcOffset = -Number(offsetMatch[1]) / 1000;
      return;
    }
    const stamps = [];
    let stampMatch;
    const stampRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    while ((stampMatch = stampRe.exec(line)) !== null) {
      const fraction = stampMatch[3] ? Number('0.' + stampMatch[3]) : 0;
      stamps.push(Number(stampMatch[1]) * 60 + Number(stampMatch[2]) + fraction);
    }
    if (stamps.length) {
      const wordStampRe = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
      const body = line.replace(stampRe, '');
      const wordParts = [];
      let wordMatch;
      let lastIndex = 0;
      let pendingStart = null;
      while ((wordMatch = wordStampRe.exec(body)) !== null) {
        const segment = body.slice(lastIndex, wordMatch.index).trim();
        if (pendingStart !== null && segment) {
          segment.split(/\s+/).filter(Boolean).forEach(function (word) { wordParts.push({ text: word, start: pendingStart + lrcOffset }); });
        } else if (pendingStart !== null && !segment && wordParts.length) {
          wordParts[wordParts.length - 1].end = pendingStart + lrcOffset;
        }
        pendingStart = Number(wordMatch[1]) * 60 + Number(wordMatch[2]) + (wordMatch[3] ? Number('0.' + wordMatch[3]) : 0);
        lastIndex = wordStampRe.lastIndex;
      }
      const tail = body.slice(lastIndex).trim();
      if (pendingStart !== null && tail) tail.split(/\s+/).filter(Boolean).forEach(function (word) { wordParts.push({ text: word, start: pendingStart + lrcOffset }); });
      else if (pendingStart !== null && wordParts.length) wordParts[wordParts.length - 1].end = pendingStart + lrcOffset;
      const text = body.replace(wordStampRe, '').trim();
      if (text) {
        stamps.forEach(function (start) {
          const item = { start: start + lrcOffset, text: text };
          if (wordParts.length) {
            const shift = start - stamps[0];
            item.words = wordParts.map(function (word, wordIndex) {
              const nextStart = wordIndex + 1 < wordParts.length ? wordParts[wordIndex + 1].start + shift : null;
              return { text: word.text, start: word.start + shift, end: word.end ? word.end + shift : (nextStart !== null ? nextStart : word.start + shift + 0.8) };
            });
            item.end = item.words[item.words.length - 1].end;
            item.wordSynced = true;
          }
          timed.push(item);
        });
      }
      return;
    }
    if (/^\[[^\]]+\]$/.test(line)) {
      if (plain.length && plain[plain.length - 1].text) plain.push({ text: '', gap: true });
      return;
    }
    if (/^(you might also like|embed|share)$/i.test(line)) return;
    if (/^<[^>]*>?$/.test(line) || /^<div\b/i.test(line)) return; // plain tag filter
    plain.push({ text: line });
  });
  let lines;
  if (timed.length >= 1) {
    lines = timed.sort(function (a, b) { return a.start - b.start; });
  } else {
    const textItems = plain.filter(function (item) { return item.text; });
    if (!textItems.length) return [];
    const duration = (audio.duration && isFinite(audio.duration) && audio.duration > 30) ? audio.duration : (track.duration || 180);
    const totalWords = textItems.reduce(function (sum, item) { return sum + item.text.split(/\s+/).filter(Boolean).length; }, 0);
    const singing = Math.max(20, totalWords / 2.8);
    const spare = Math.max(0, duration - singing);
    let startAt = Math.max(3, Math.min(16, spare * 0.25));
    let endAt = duration - Math.max(2, Math.min(10, spare * 0.15));
    if (endAt - startAt < singing * 0.72) {
      startAt = Math.max(3, Math.min(10, duration * 0.045));
      endAt = Math.max(startAt + 20, duration - 3);
    }
    const weights = plain.map(function (item) {
      if (item.gap) return 2.8;
      const words = item.text.split(/\s+/).filter(Boolean).length;
      return words + item.text.length / 45;
    });
    const totalWeight = weights.reduce(function (sum, value) { return sum + value; }, 0) || 1;
    let cursor = startAt;
    lines = [];
    plain.forEach(function (item, index) {
      const span = (endAt - startAt) * weights[index] / totalWeight;
      if (item.text) lines.push({ start: cursor, end: cursor + span, text: item.text, estimated: true });
      cursor += span;
    });
  }
  lines.forEach(function (line, index) {
    const nextStart = index + 1 < lines.length ? lines[index + 1].start : null;
    const words = line.text.split(/\s+/).filter(Boolean);
    // preset word timings
    if (line.words && line.words.length) {
      line.words.forEach(function (word, wordIndex) {
        const nextWordStart = wordIndex + 1 < line.words.length ? line.words[wordIndex + 1].start : null;
        if (!word.end || word.end <= word.start) word.end = nextWordStart !== null ? nextWordStart : word.start + 0.8;
        const maxDuration = Math.min(2.2, Math.max(0.55, 0.38 + word.text.length * 0.11));
        word.end = Math.min(word.end, word.start + maxDuration);
        if (nextWordStart !== null) word.end = Math.min(word.end, Math.max(word.start + 0.05, nextWordStart));
        else if (nextStart !== null) word.end = Math.min(word.end, Math.max(word.start + 0.05, nextStart));
        if (word.end < word.start + 0.05) word.end = word.start + 0.05;
      });
      line.start = line.words[0].start;
      line.end = Math.max(line.words[line.words.length - 1].end, line.start + 0.08);
      return;
    }
    const sung = Math.max(0.85, Math.min(6.5, words.length / 2.65));
    if (line.estimated) line.end = Math.min(line.end || line.start + sung, line.start + sung);
    if (!line.end) {
      line.end = nextStart !== null ? Math.min(nextStart - 0.06, line.start + sung) : line.start + sung;
    }
    if (nextStart !== null && line.end > nextStart - 0.06) line.end = Math.max(line.start + 0.55, nextStart - 0.06);
    if (line.end <= line.start + 0.55) line.end = line.start + 0.55;
    const usable = Math.max(0.5, line.end - line.start);
    const weights = words.map(function (word) {
      const clean = word.replace(/[^\p{L}\p{N}]/gu, '');
      return Math.pow(clean.length || 1, 0.72) + 0.55;
    });
    const totalWeight = weights.reduce(function (sum, value) { return sum + value; }, 0) || 1;
    let cursor = line.start;
    line.words = words.map(function (word, wordIndex) {
      const span = usable * weights[wordIndex] / totalWeight;
      const item = { text: word, start: cursor, end: cursor + span };
      cursor += span;
      return item;
    });
  });
  let previousWord = null;
  lines.forEach(function (line) {
    if (!line.words || !line.words.length) return;
    line.words.forEach(function (word) {
      if (previousWord && word.start < previousWord.start + 0.04) word.start = previousWord.start + 0.04;
      const maxDuration = Math.min(2.2, Math.max(0.55, 0.38 + word.text.length * 0.11));
      word.end = Math.min(Math.max(word.end, word.start + 0.04), word.start + maxDuration);
      if (previousWord && previousWord.end > word.start) previousWord.end = Math.max(previousWord.start + 0.04, word.start);
      previousWord = word;
    });
  });
  lines.forEach(function (line) {
    if (!line.words || !line.words.length) return;
    line.start = line.words[0].start;
    line.end = line.words[line.words.length - 1].end;
  });
  return lines;
}

function ensureEqBars() {
  if (karaokeEq.children.length) return;
  for (let i = 0; i < 56; i++) karaokeEq.appendChild(document.createElement('span'));
}
function karaokeLoop(timestamp) {
  if (karaokeOverlay.hidden) {
    karaokeFrame = null;
    return;
  }
  updateKaraoke(false);
  const now = timestamp || 0;
  if (!karaokeLoop._lastEq || now - karaokeLoop._lastEq >= 33) { karaokeLoop._lastEq = now; updateEqVisual(now); }
  karaokeFrame = requestAnimationFrame(karaokeLoop);
}


if (window.desktopAPI && window.desktopAPI.onLyricsAligned) {
  window.desktopAPI.onLyricsAligned(function (payload) {
    const track = queue[current];
    if (!payload || !track || String(payload.trackId) !== String(track.id)) return;
    const sourceEl = document.getElementById('karaokeSource');
    if (payload.failed) {
      markLyricsSyncGate(track.id, 'failed');
      if (karaokeLines && karaokeLines._whisperPartial) { pendingAlignmentTrackId = ''; if (sourceEl) sourceEl.textContent = 'Whisper проверил слова по аудио'; return; }
      if (sourceEl && pendingAlignmentTrackId === String(track.id)) sourceEl.textContent = sourceEl.textContent.replace(' · синхронизирую слова по аудио…', '').replace(' · синхронизирую слова по аудио', '');
      if (sourceEl && sourceEl.textContent.indexOf('не удалось синхронизировать') === -1) sourceEl.textContent = (sourceEl.textContent ? sourceEl.textContent + ' · ' : '') + 'не удалось синхронизировать по аудио';
      pendingAlignmentTrackId = '';
      return;
    }
    if (payload.partial && Array.isArray(payload.wordTimes)) {
      payload.wordTimes.forEach(function (item) {
        const line = karaokeLines[item.line];
        if (!line || !line.words || !line.words[item.word]) return;
        const word = line.words[item.word];
        word.start = Math.max(0, Number(item.start) || 0);
        word.end = Math.max(word.start + 0.08, Number(item.end) || word.start + 0.2);
        if (item.word === 0) line.start = word.start;
        line.end = Math.max(line.end || 0, word.end);
        if (item.word === line.words.length - 1) line.end = word.end;
        const lineEl = karaokeLinesEl.children[item.line];
        const wordEl = lineEl ? lineEl.querySelectorAll('.k-word')[item.word] : null;
        if (wordEl) {
          wordEl.dataset.start = word.start;
          wordEl.dataset.end = word.end;
          wordEl._syncState = undefined;
          wordEl._syncFill = undefined;
          const letters = Array.from(wordEl.querySelectorAll('.k-letter'));
          letters.forEach(function (letterEl, letterIndex) {
            const span = Math.max(0.05, word.end - word.start);
            letterEl.dataset.start = word.start + span * letterIndex / Math.max(1, letters.length);
            letterEl.dataset.end = word.start + span * (letterIndex + 1) / Math.max(1, letters.length);
          });
        }
      });
      const flatWords = [];
      karaokeLines.forEach(function (line) { (line.words || []).forEach(function (word) { flatWords.push(word); }); });
      let previousWord = null;
      flatWords.forEach(function (word) {
        if (previousWord && word.start < previousWord.start + 0.04) word.start = previousWord.start + 0.04;
        const maxDuration = Math.min(2.2, Math.max(0.55, 0.38 + word.text.length * 0.11));
        word.end = Math.min(Math.max(word.end, word.start + 0.04), word.start + maxDuration);
        if (previousWord && previousWord.end > word.start) previousWord.end = Math.max(previousWord.start + 0.04, word.start);
        previousWord = word;
      });
      karaokeLines.forEach(function (line, lineIndex) {
        if (!line.words || !line.words.length) return;
        line.start = line.words[0].start;
        line.end = line.words[line.words.length - 1].end;
        const lineEl = karaokeLinesEl.children[lineIndex];
        if (!lineEl) return;
        lineEl.dataset.start = line.start;
        lineEl.dataset.end = line.end;
        Array.from(lineEl.querySelectorAll('.k-word')).forEach(function (wordEl, wordIndex) {
          const word = line.words[wordIndex];
          if (!word) return;
          wordEl.dataset.start = word.start;
          wordEl.dataset.end = word.end;
          wordEl._syncState = undefined;
          wordEl._syncFill = undefined;
          const letters = Array.from(wordEl.querySelectorAll('.k-letter'));
          letters.forEach(function (letterEl, letterIndex) {
            const span = Math.max(0.04, word.end - word.start);
            letterEl.dataset.start = word.start + span * letterIndex / Math.max(1, letters.length);
            letterEl.dataset.end = word.start + span * (letterIndex + 1) / Math.max(1, letters.length);
          });
        });
      });
      karaokeLines._whisperPartial = true;
      if (sourceEl) sourceEl.textContent = payload.coveredUntil ? 'Whisper проверяет слова впереди · готово до ' + formatTime(payload.coveredUntil) : 'Whisper проверяет слова по аудио';
      if ((payload.coveredUntil || 0) >= 12 || payload.wordTimes.length >= 8) markLyricsSyncGate(track.id, 'ready');
      updateKaraoke(false);
      return;
    }
    if (!payload.text) return;
    if (!payload.partialText) pendingAlignmentTrackId = '';
    const alignedLines = parseLyrics(payload.text, track);
    const sameShape = alignedLines.length === karaokeLines.length && alignedLines.every(function (line, i) { return line.words && karaokeLines[i].words && line.words.length === karaokeLines[i].words.length; });
    karaokeLines = alignedLines;
    if (!payload.partialText || (payload.coveredUntil || 0) >= 12) markLyricsSyncGate(track.id, alignedLines.length ? 'ready' : 'failed');
    if (sourceEl) sourceEl.textContent = payload.partialText ? 'Whisper проверяет слова впереди · готово до ' + formatTime(payload.coveredUntil || 0) : (Number(payload.confidence) >= 0.35 ? 'Слова синхронизированы по аудио' : 'Тайминги слов рассчитаны по строкам');
    document.getElementById('lyricsText').textContent = karaokeLines.map(function (line) { return line.text; }).join(String.fromCharCode(10));
    if (!karaokeOverlay.hidden) {
      if (sameShape) {
        Array.from(karaokeLinesEl.children).forEach(function (lineEl, lineIndex) {
          const line = karaokeLines[lineIndex];
          if (!line) return;
          lineEl.dataset.start = line.start;
          lineEl.dataset.end = line.end;
          Array.from(lineEl.querySelectorAll('.k-word')).forEach(function (wordEl, wordIndex) {
            const word = line.words[wordIndex];
            if (!word) return;
            wordEl.dataset.start = word.start;
            wordEl.dataset.end = word.end;
            wordEl._syncState = -1;
            wordEl._syncFill = '';
            const letters = Array.from(wordEl.querySelectorAll('.k-letter'));
            letters.forEach(function (letterEl, letterIndex) {
              const span = Math.max(0.04, word.end - word.start);
              letterEl.dataset.start = word.start + span * letterIndex / Math.max(1, letters.length);
              letterEl.dataset.end = word.start + span * (letterIndex + 1) / Math.max(1, letters.length);
            });
          });
        });
        karaokeIndex = -1;
        karaokeLastStarted = -1;
        updateKaraoke(true);
      } else renderKaraoke(track, 'Для этого трека текст не указан.');
    }
  });
}
async function loadLyrics(track) {
  if (!track) return;
  const gateTrackId = String(track.id);
  if (lyricsSyncGate.trackId === gateTrackId && lyricsSyncGate.status === 'waiting' && lyricsSyncGate.loadStarted) return lyricsSyncGate.promise;
  if (lyricsSyncGate.trackId === gateTrackId && lyricsSyncGate.status === 'ready' && karaokeLines.length) return Promise.resolve(true);
  if (lyricsSyncGate.trackId === gateTrackId && lyricsSyncGate.status === 'timeout') return Promise.resolve(false);
  beginLyricsSyncGate(track);
  lyricsSyncGate.loadStarted = true;
  lyricsLoadedTrackId = String(track.id);
  pendingAlignmentTrackId = '';
  karaokeLastStarted = -1;
  const seq = ++lyricsSeq;
  document.getElementById('lyricsTitle').textContent = track.title;
  document.getElementById('lyricsArtist').textContent = track.artist;
  paintCover(document.getElementById('lyricsCover'), track);
  const text = document.getElementById('lyricsText');
  text.textContent = 'Загружаю текст…';
  karaokeLines = [];
  document.getElementById('karaokeSource').textContent = 'Загружаю текст…';
  renderKaraoke(track, 'Загружаю текст…');
  const whisperKey = whisperTrackKey(track);
  if (shouldWhisperAnalyze(track) && whisperLyricsCache.has(whisperKey)) {
    karaokeLines = parseLyrics(whisperLyricsCache.get(whisperKey), track);
    document.getElementById('karaokeSource').textContent = 'Текст разобран Whisper · синхронизация по словам';
    text.textContent = karaokeLines.length ? karaokeLines.map(function (line) { return line.text; }).join(String.fromCharCode(10)) : 'Whisper не нашёл слов в этом треке.';
    renderKaraoke(track, 'Whisper не нашёл слов в этом треке.');
    markLyricsSyncGate(track.id, 'ready');
    return;
  }
  if (window.desktopAPI && window.desktopAPI.primeLyrics && (token() || track.source === 'soundcloud')) window.desktopAPI.primeLyrics(token(), track, audio.currentTime || 0).catch(function () {});
  try {
    if (!window.desktopAPI || !window.desktopAPI.getLyrics) throw new Error('lyrics unavailable');
    const result = await Promise.race([window.desktopAPI.getLyrics(token(), track), new Promise(function (resolve, reject) { setTimeout(function () { reject(new Error('lyrics timeout')); }, 15000); })]);
    if (seq !== lyricsSeq) return;
    if (lyricsSyncGate.trackId === gateTrackId && lyricsSyncGate.status === 'ready') { pendingAlignmentTrackId = ''; return; }
    const raw = typeof result === 'string' ? result : (result && result.text ? result.text : '');
    karaokeLines = parseLyrics(raw, track);
    const source = result && result.source === 'lrclib' ? 'Текст LRCLIB · синхронизация по строкам' : (result && result.source === 'genius' ? 'Текст Genius · синхронизация рассчитана по словам' : (result && result.source === 'shazam' ? 'Текст Shazam · синхронизация рассчитана по словам' : (result && result.source === 'lyricsovh' ? 'Текст Lyrics.ovh · синхронизация рассчитана по словам' : (result && result.synced ? 'Текст Яндекс Музыки · синхронизация по словам' : 'Текст Яндекс Музыки · тайминги рассчитаны по словам'))));
    const sourceLabel = result && result.aligned ? (Number(result.confidence) >= 0.35 ? 'Слова синхронизированы по аудио' : 'Тайминги слов рассчитаны по строкам') : source;
    const emptyLyricsMessage = result && result.aligning ? 'Распознаю текст по аудио…' : 'Для этого трека текст не указан.';
    document.getElementById('karaokeSource').textContent = karaokeLines.length ? sourceLabel : (result && result.aligning ? 'Синхронизирую слова по аудио…' : '');
    text.textContent = karaokeLines.length ? karaokeLines.map(function (line) { return line.text; }).join(String.fromCharCode(10)) : emptyLyricsMessage;
    renderKaraoke(track, emptyLyricsMessage);
    if (!result.aligning) {
      markLyricsSyncGate(track.id, 'ready');
      if (window.desktopAPI && window.desktopAPI.cancelLyricsPrime) window.desktopAPI.cancelLyricsPrime(track.id);
    } else if (lyricsSyncGate.trackId === gateTrackId && lyricsSyncGate.status === 'failed') pendingAlignmentTrackId = '';
    else { pendingAlignmentTrackId = String(track.id); if (result.synced && karaokeLines.length) markLyricsSyncGate(track.id, 'ready'); const sourceEl = document.getElementById('karaokeSource'); if (sourceEl && karaokeLines.length) sourceEl.textContent = (sourceEl.textContent ? sourceEl.textContent + ' · ' : '') + 'синхронизирую слова по аудио…'; }
  } catch (error) {
    if (seq !== lyricsSeq) return;
    markLyricsSyncGate(track.id, 'failed');
    karaokeLines = [];
    document.getElementById('karaokeSource').textContent = '';
    text.textContent = 'Текст этого трека сейчас недоступен.';
    renderKaraoke(track, 'Текст этого трека сейчас недоступен.');
  }
}
audio.addEventListener('play', function () {
  const track = queue[current];
  if (track) markLyricsPlaybackStarted(track.id);
  if (track && lyricsLoadedTrackId !== String(track.id)) loadLyrics(track);
});
let lastLyricsPositionSentAt = 0;
function sendLyricsPosition(force) {
  const track = queue[current];
  if (!track || !window.desktopAPI || !window.desktopAPI.sendLyricsPosition) return;
  const now = Date.now();
  if (!force && now - lastLyricsPositionSentAt < 1000) return;
  lastLyricsPositionSentAt = now;
  window.desktopAPI.sendLyricsPosition(track.id, audio.currentTime || 0);
}
audio.addEventListener('timeupdate', function () { sendLyricsPosition(false); });
audio.addEventListener('seeked', function () { sendLyricsPosition(true); });
function openLyrics() {
  const track = queue[current];
  if (authRequired && (!track || track.source !== 'soundcloud')) return openModal();
  if (!track) {
    accountStatus.textContent = 'сначала выберите трек';
    return;
  }
  lastFocused = document.activeElement;
  lyricsPanel.hidden = true;
  karaokeOverlay.hidden = false;
  ensureEqBars();
  document.getElementById('karaokeClose').focus();
  if (lyricsLoadedTrackId !== String(track.id) || !karaokeLines.length) loadLyrics(track);
  else renderKaraoke(track);
  if (!karaokeFrame) karaokeFrame = requestAnimationFrame(karaokeLoop);
}
function closeLyrics() {
  karaokeOverlay.hidden = true;
  lyricsPanel.hidden = true;
  if (karaokeFrame) cancelAnimationFrame(karaokeFrame);
  karaokeFrame = null;
  if (lastFocused && lastFocused.focus) lastFocused.focus();
}
document.getElementById('lyricsBtn').addEventListener('click', openLyrics);
document.getElementById('karaokeClose').addEventListener('click', closeLyrics);
document.getElementById('lyricsClose').addEventListener('click', closeLyrics);
lyricsPanel.addEventListener('click', function (event) { if (event.target === lyricsPanel) closeLyrics(); });
function setProfile(name, status, avatarText) {
  document.getElementById('profileName').textContent = 'Вайбик';
  accountStatus.textContent = status;
  const profileAvatar = document.getElementById('profileAvatar'); profileAvatar.dataset.initial = avatarText; profileAvatar.setAttribute('aria-label', 'Вайбик');
}
function setAuthRequired(required, message) {
  authRequired = required;
  document.body.classList.toggle('auth-locked', required);
  modalClose.hidden = required;
  logoutButton.hidden = required;
  yandexIdButton.textContent = required ? 'Войти через Яндекс ID' : 'Сменить аккаунт';
  document.getElementById('loginTitle').textContent = required ? 'Вход в Яндекс Музыку' : 'Аккаунт Яндекс Музыки';
  document.getElementById('loginDescription').textContent = required ? 'Для полного доступа войдите через Яндекс ID. Гостевого режима в приложении нет.' : 'Вы вошли в аккаунт. Карточки, треки и тексты загружаются из Яндекс Музыки.';
  if (required) {
    modal.hidden = false;
    setProfile('Вход требуется', 'Яндекс ID', 'Я');
  }
  if (message) tokenStatus.textContent = message;
}
function openModal() {
  lastFocused = document.activeElement;
  clearTimeout(window.__appleSettingsRevealTimer);
  clearTimeout(window.__appleSettingsHideTimer);
  modal.classList.remove('apple-settings-closing');
  if (document.body.dataset.theme === 'apple') document.body.classList.add('apple-settings-open');
  else document.body.classList.remove('apple-settings-open');
  modal.hidden = false;
  const target = authRequired ? yandexIdButton : modalClose;
  if (target) target.focus({ preventScroll: true });
}
function closeModal() {
  if (authRequired) return;
  if (document.body.dataset.theme === 'apple' && !modal.hidden) {
    if (modal.classList.contains('apple-settings-closing')) return;
    modal.classList.add('apple-settings-closing');
    window.__appleSettingsRevealTimer = setTimeout(function () { document.body.classList.remove('apple-settings-open'); }, 300);
    window.__appleSettingsHideTimer = setTimeout(function () {
      modal.hidden = true;
      modal.classList.remove('apple-settings-closing');
      if (lastFocused && lastFocused.focus) lastFocused.focus();
    }, 470);
    return;
  }
  modal.hidden = true;
  document.body.classList.remove('apple-settings-open');
  if (lastFocused && lastFocused.focus) lastFocused.focus();
}
document.querySelector('.settings-open').addEventListener('click', openModal);
modalClose.addEventListener('click', closeModal);
modal.addEventListener('click', function (event) { if (event.target === modal) closeModal(); });
modal.addEventListener('keydown', function (event) {
  if (event.key === 'Escape') { event.preventDefault(); closeModal(); return; }
  if (event.key !== 'Tab') return;
  const focusable = Array.from(modal.querySelectorAll('button,input,[tabindex]:not([tabindex="-1"])')).filter(function (element) { return !element.disabled && !element.hidden && element.offsetParent !== null; });
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
function clearContent() {
  queue = [];
  likedTracks = [];
  userPlaylists = [];
  likedIds = new Set();
  current = -1;
  showWaitingPlayer();
  renderEmpty(homeCards, 'Войдите через Яндекс ID, чтобы загрузить подборки.');
  renderEmpty(libraryCards, 'Войдите через Яндекс ID, чтобы загрузить библиотеку.');
  renderEmpty(playlistCards, 'Войдите через Яндекс ID, чтобы загрузить плейлисты.');
  renderEmpty(trackList, 'Войдите через Яндекс ID, чтобы загрузить треки.');
  renderEmpty(searchResults, 'Поиск доступен после входа через Яндекс ID.');
  renderEmpty(favoritesList, 'Любимые треки доступны после входа через Яндекс ID.');
  syncNowLike();
}
async function clearSession(message) {
  authToken = '';
  uid = null;
  account = null;
  localStorage.removeItem('yandexMusicToken');
  if (window.desktopAPI && window.desktopAPI.clearAuth) {
    try { await window.desktopAPI.clearAuth(); } catch (error) {}
  }
  clearContent();
  setAuthRequired(true, message || 'Вы вышли из аккаунта. Для доступа войдите через Яндекс ID.');
  openModal();
}

const checkUpdateButton = document.getElementById('checkUpdateButton');
const installUpdateButton = document.getElementById('installUpdateButton');
const openReleaseButton = document.getElementById('openReleaseButton');
const updateVersionText = document.getElementById('updateVersionText');
const updateStatus = document.getElementById('updateStatus');
const updateProgress = document.getElementById('updateProgress');
const updateProgressBar = document.getElementById('updateProgressBar');
const updateNotes = document.getElementById('updateNotes');
let updateBusy = false;
function formatUpdateSize(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return value + ' Б';
  if (value < 1024 * 1024) return Math.round(value / 1024) + ' КБ';
  return (value / 1024 / 1024).toFixed(1).replace('.', ',') + ' МБ';
}
function setUpdateBusy(busy) {
  updateBusy = busy;
  if (checkUpdateButton) checkUpdateButton.disabled = busy;
  if (installUpdateButton) installUpdateButton.disabled = busy;
  if (openReleaseButton) openReleaseButton.disabled = busy;
}
function setUpdateProgress(percent, visible) {
  if (!updateProgress || !updateProgressBar) return;
  updateProgress.hidden = !visible;
  updateProgressBar.style.width = Math.max(0, Math.min(100, Number(percent || 0))) + '%';
}
async function refreshUpdateVersion() {
  if (!updateVersionText) return;
  if (!window.desktopAPI || !window.desktopAPI.getUpdateState) {
    updateVersionText.textContent = 'Проверка обновлений доступна в настольной версии приложения.';
    if (checkUpdateButton) checkUpdateButton.disabled = true;
    return;
  }
  try {
    const state = await window.desktopAPI.getUpdateState();
    updateVersionText.textContent = 'Текущая версия ' + state.currentVersion + '. Проверка смотрит последний релиз на GitHub.';
    if (state.rolledBackFrom) updateStatus.textContent = 'Предыдущее обновление ' + state.rolledBackFrom + ' было отменено после неудачного запуска. Сейчас работает версия ' + state.currentVersion + '.';
  } catch (error) {
    updateVersionText.textContent = 'Не удалось определить текущую версию приложения.';
  }
}
if (window.desktopAPI && window.desktopAPI.onUpdateProgress) {
  window.desktopAPI.onUpdateProgress(function (payload) {
    if (!payload) return;
    if (payload.message) updateStatus.textContent = payload.message;
    setUpdateProgress(payload.percent, payload.phase !== 'error');
    if (payload.phase === 'error') setUpdateBusy(false);
  });
}
if (checkUpdateButton) {
  checkUpdateButton.addEventListener('click', async function () {
    if (updateBusy || !window.desktopAPI || !window.desktopAPI.checkForUpdates) return;
    setUpdateBusy(true);
    installUpdateButton.hidden = true;
    openReleaseButton.hidden = true;
    updateNotes.hidden = true;
    updateStatus.textContent = 'Проверяю последний релиз на GitHub.';
    setUpdateProgress(12, true);
    try {
      const result = await window.desktopAPI.checkForUpdates();
      setUpdateProgress(0, false);
      if (!result || !result.ok) {
        updateStatus.textContent = result && result.message ? result.message : 'Не удалось проверить обновление.';
        return;
      }
      updateVersionText.textContent = 'Текущая версия ' + result.currentVersion + '. Последняя версия на GitHub ' + result.latestVersion + '.';
      if (!result.updateAvailable) {
        updateStatus.textContent = 'Установлена последняя версия.';
        return;
      }
      if (result.notes) {
        updateNotes.textContent = result.notes;
        updateNotes.hidden = false;
      }
      if (result.fullUpdateRequired) {
        updateStatus.textContent = 'Вышла версия ' + result.latestVersion + '. Приложение само скачает и установит полную сборку.';
        installUpdateButton.hidden = false;
        return;
      }
      updateStatus.textContent = 'Вышла версия ' + result.latestVersion + '. Изменилось файлов ' + result.changedCount + '. Размер загрузки ' + formatUpdateSize(result.downloadSize) + '.';
      installUpdateButton.hidden = false;
    } catch (error) {
      setUpdateProgress(0, false);
      updateStatus.textContent = 'Не удалось проверить обновление. Проверьте подключение к интернету и попробуйте ещё раз.';
    } finally {
      setUpdateBusy(false);
    }
  });
}
if (installUpdateButton) {
  installUpdateButton.addEventListener('click', async function () {
    if (updateBusy || !window.desktopAPI || !window.desktopAPI.installUpdate) return;
    setUpdateBusy(true);
    updateStatus.textContent = 'Готовлю обновление.';
    setUpdateProgress(2, true);
    try {
      const result = await window.desktopAPI.installUpdate();
      if (!result || !result.ok) {
        setUpdateProgress(0, false);
        updateStatus.textContent = result && result.message ? result.message : 'Не удалось установить обновление.';
        setUpdateBusy(false);
        return;
      }
      updateStatus.textContent = 'Обновление ' + result.version + ' готово. Приложение перезапускается.';
      setUpdateProgress(100, true);
    } catch (error) {
      setUpdateProgress(0, false);
      updateStatus.textContent = 'Не удалось установить обновление. Текущая версия продолжает работать.';
      setUpdateBusy(false);
    }
  });
}
if (openReleaseButton) {
  openReleaseButton.addEventListener('click', async function () {
    if (updateBusy || !window.desktopAPI || !window.desktopAPI.openUpdateRelease) return;
    try { await window.desktopAPI.openUpdateRelease(); }
    catch (error) { updateStatus.textContent = 'Не удалось открыть страницу релиза.'; }
  });
}
refreshUpdateVersion();

logoutButton.addEventListener('click', function () { clearSession(); });
async function initAccount() {
  await loadStoredAuth();
  if (!token()) {
    clearContent();
    setAuthRequired(true, 'Для полного доступа войдите через Яндекс ID.');
    openModal();
    return false;
  }
  if (!window.desktopAPI) {
    clearContent();
    setAuthRequired(true, 'Вход через Яндекс ID доступен в настольной сборке приложения.');
    openModal();
    return false;
  }
  setAuthRequired(true, 'Проверяю сохранённый вход через Яндекс ID…');
  accountStatus.textContent = 'подключаюсь';
  try {
    const status = await api('/account/status');
    account = status.account || {};
    uid = account.uid;
    if (!uid) throw new Error('API 401');
    await persistAuth();
    setAuthRequired(false, 'Аккаунт подключён. Загружаю данные из Яндекс Музыки.');
    const name = account.displayName || account.login || 'Мой аккаунт';
    setProfile(name, 'подключено', name.charAt(0).toUpperCase());
    modal.hidden = true;
    await loadHomeData();
    accountStatus.textContent = 'подключено';
    return true;
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    if (message.indexOf('401') !== -1 || message.indexOf('403') !== -1) {
      await clearSession('Сохранённый вход больше не действует. Войдите через Яндекс ID ещё раз.');
    } else {
      uid = null;
      clearContent();
      setAuthRequired(true, 'Не удалось подключиться к Яндекс Музыке. Проверьте интернет и войдите через Яндекс ID.');
      openModal();
    }
    return false;
  }
}
yandexIdButton.addEventListener('click', async function () {
  if (!window.desktopAPI || !window.desktopAPI.loginWithYandexId) {
    tokenStatus.textContent = 'Вход через Яндекс ID доступен в настольной сборке приложения.';
    return;
  }
  const originalText = yandexIdButton.textContent;
  yandexIdButton.disabled = true;
  yandexIdButton.textContent = 'Ожидаю вход…';
  tokenStatus.textContent = 'Завершите вход в окне Яндекс ID.';
  try {
    const result = await window.desktopAPI.loginWithYandexId();
    if (result && result.token) {
      authToken = result.token;
      account = null;
      uid = null;
      await persistAuth();
      await initAccount();
    } else if (result && result.alreadyOpen) {
      tokenStatus.textContent = 'Окно входа уже открыто.';
    } else if (result && result.error) {
      tokenStatus.textContent = 'Вход не завершён. ' + result.error;
    } else {
      tokenStatus.textContent = 'Вход отменён. Для доступа завершите вход через Яндекс ID.';
    }
  } catch (error) {
    tokenStatus.textContent = 'Не удалось открыть вход через Яндекс ID. Попробуйте ещё раз.';
  } finally {
    yandexIdButton.disabled = false;
    yandexIdButton.textContent = authRequired ? 'Войти через Яндекс ID' : originalText;
  }
});
document.addEventListener('keydown', function (event) {
  if (event.key === 'Escape' && !karaokeOverlay.hidden) { closeLyrics(); return; }
  if (authRequired) return;
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (event.code === 'Space') { event.preventDefault(); playBtn.click(); }
  if (event.code === 'ArrowRight' && event.ctrlKey) nextTrack(true);
  if (event.code === 'ArrowLeft' && event.ctrlKey && queue.length) loadTrack(current - 1, true);
});
if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', function () { if (!playing) playBtn.click(); });
  navigator.mediaSession.setActionHandler('pause', function () { if (playing) playBtn.click(); });
  navigator.mediaSession.setActionHandler('nexttrack', function () { nextTrack(true); });
  navigator.mediaSession.setActionHandler('previoustrack', function () { if (queue.length) loadTrack(current - 1, true); });
}
clearContent();
setAuthRequired(true, 'Для полного доступа войдите через Яндекс ID.');
initAccount();


/* settings artist wave karaoke modes */
let waveActive = false;
let waveFetching = false;
let waveBatchId = null;
let waveStation = 'user:onyourwave';
let waveSeedId = null;
let waveStartedTrackId = null;
let waveFinishType = null;
let waveExcludeIds = new Set();
let waveHistoryIds = [];
try { waveHistoryIds = JSON.parse(localStorage.getItem('waveHistoryIds') || '[]').map(String).slice(0, 500); } catch (error) { waveHistoryIds = []; }
function waveTrackKey(track) { return track ? String(track.rawId || track.id || '') : ''; }
function rememberWaveTrack(track) {
  const key = waveTrackKey(track);
  if (!key) return;
  waveHistoryIds = [key].concat(waveHistoryIds.filter(function (id) { return id !== key; })).slice(0, 500);
  try { localStorage.setItem('waveHistoryIds', JSON.stringify(waveHistoryIds)); } catch (error) {}
}

let playedTrackIds = [];
try { playedTrackIds = JSON.parse(localStorage.getItem('playedTrackIds') || '[]').map(String).slice(0, 50000); } catch (error) { playedTrackIds = []; }
let waveLibraryKnownIds = new Set();
try { JSON.parse(localStorage.getItem('waveLibraryKnownIds') || '[]').forEach(function (id) { waveLibraryKnownIds.add(String(id)); }); } catch (error) {}
let waveKnownLoadedAt = 0;
let waveKnownPromise = null;
function addKnownValue(set, value) {
  if (value === null || value === undefined || value === '') return;
  const text = String(value);
  set.add(text);
  set.add(text.split(':')[0]);
}
function addKnownTrack(set, track) {
  if (!track) return;
  addKnownValue(set, track.id);
  addKnownValue(set, track.rawId);
  addKnownValue(set, track.fullId);
}
function rememberPlayedTrack(track) {
  if (!track) return;
  const key = String(track.rawId || track.id || '').split(':')[0];
  if (!key) return;
  playedTrackIds = [key].concat(playedTrackIds.filter(function (id) { return id !== key; })).slice(0, 50000);
  try { localStorage.setItem('playedTrackIds', JSON.stringify(playedTrackIds)); } catch (error) {}
}
async function refreshKnownWaveTracks(force) {
  const known = new Set();
  playedTrackIds.forEach(function (id) { addKnownValue(known, id); });
  waveHistoryIds.forEach(function (id) { addKnownValue(known, id); });
  likedIds.forEach(function (id) { addKnownValue(known, id); });
  likedTracks.forEach(function (track) { addKnownTrack(known, track); });
  if (!force && waveKnownLoadedAt && Date.now() - waveKnownLoadedAt < 300000) {
    waveLibraryKnownIds.forEach(function (id) { addKnownValue(known, id); });
    return known;
  }
  if (waveKnownPromise) {
    const cachedLibrary = await waveKnownPromise;
    cachedLibrary.forEach(function (id) { addKnownValue(known, id); });
    return known;
  }
  waveKnownPromise = (async function () {
    const library = new Set();
    try {
      if (isReal()) {
        if (!likedIds.size) { try { await loadLiked(); } catch (error) {} }
        likedIds.forEach(function (id) { addKnownValue(library, id); });
        let playlists = userPlaylists;
        if (!playlists.length) { try { playlists = await loadUserPlaylists(); } catch (error) { playlists = []; } }
        const list = Array.isArray(playlists) ? playlists : [];
        for (let i = 0; i < list.length; i += 4) {
          const chunk = list.slice(i, i + 4);
          await Promise.all(chunk.map(async function (playlist) {
            if (!playlist) return;
            const owner = (playlist.owner && (playlist.owner.uid || playlist.owner.id)) || playlist.ownerUid || playlist.uid || uid;
            const kind = playlist.kind !== undefined && playlist.kind !== null ? playlist.kind : playlist.id;
            if (kind === undefined || kind === null) return;
            try {
              const detail = await api('/users/' + encodeURIComponent(owner) + '/playlists/' + encodeURIComponent(kind));
              const tracks = detail && Array.isArray(detail.tracks) ? detail.tracks : [];
              tracks.forEach(function (item) {
                const raw = item && item.track ? item.track : item;
                if (!raw) return;
                addKnownValue(library, raw.id);
                if (raw.albumId) addKnownValue(library, String(raw.id) + ':' + raw.albumId);
                if (raw.albums && raw.albums.length && raw.albums[0].id) addKnownValue(library, String(raw.id) + ':' + raw.albums[0].id);
              });
            } catch (error) {}
          }));
        }
      }
    } catch (error) {}
    waveLibraryKnownIds = library;
    try { localStorage.setItem('waveLibraryKnownIds', JSON.stringify(Array.from(library).slice(0, 50000))); } catch (error) {}
    waveKnownLoadedAt = Date.now();
    return library;
  })();
  try {
    const library = await waveKnownPromise;
    library.forEach(function (id) { addKnownValue(known, id); });
  } finally {
    waveKnownPromise = null;
  }
  return known;
}
async function sendWaveFeedback(type, track, seconds) {
  try {
    if (track && track.source === 'soundcloud') return false;
    const params = new URLSearchParams();
    params.set('type', type);
    params.set('timestamp', new Date().toISOString());
    params.set('from', 'desktop');
    const batchId = (track && track.waveBatchId) || waveBatchId;
    if (batchId) params.set('batchId', batchId);
    if (type !== 'radioStarted' && track) {
      params.set('trackId', waveTrackKey(track));
      params.set('totalPlayedSeconds', String(Math.max(0, Math.round(Number(seconds) || 0))));
    }
    await api('/rotor/station/' + waveStation + '/feedback', 'POST', params.toString());
    return true;
  } catch (error) { return false; }
}
function handleWaveTrackChange(previousTrack, nextTrack) {
  try {
    if (!waveActive || !nextTrack) return;
    const nextKey = waveTrackKey(nextTrack);
    if (previousTrack && waveStartedTrackId && waveStartedTrackId === waveTrackKey(previousTrack) && waveTrackKey(previousTrack) !== nextKey) {
      sendWaveFeedback(waveFinishType || 'skip', previousTrack, audio.currentTime || 0);
    }
    waveFinishType = null;
    waveStartedTrackId = nextKey;
    rememberWaveTrack(nextTrack);
    sendWaveFeedback('trackStarted', nextTrack, 0);
  } catch (error) {}
}

let artistTracks = [];
try { if (!localStorage.getItem('syncThemeAppliedV5')) { localStorage.setItem('appTheme', 'sync'); localStorage.setItem('syncThemeAppliedV5', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('appleThemeApplied')) { localStorage.setItem('appTheme', 'apple'); localStorage.setItem('appleThemeApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('appleDockApplied')) { localStorage.setItem('appTheme', 'apple'); localStorage.setItem('appleDockApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('appleDockShineApplied')) { localStorage.setItem('appTheme', 'apple'); localStorage.setItem('appleDockShineApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('appleSettingsIslandApplied')) { localStorage.setItem('appTheme', 'apple'); localStorage.setItem('appleSettingsIslandApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('appleSettingsBlurApplied')) { localStorage.setItem('appTheme', 'apple'); localStorage.setItem('appleSettingsBlurApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('claudeVideoKaraokeApplied')) { localStorage.setItem('karaokeMode', 'claude'); localStorage.setItem('claudeVideoKaraokeApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('claudeSemanticEffectsApplied')) { localStorage.setItem('karaokeMode', 'claude'); localStorage.setItem('claudeSemanticEffectsApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('claudeSmooth3dApplied')) { localStorage.setItem('karaokeMode', 'claude'); localStorage.setItem('claudeSmooth3dApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('claudeFxTimingApplied')) { localStorage.setItem('karaokeMode', 'claude'); localStorage.setItem('claudeFxTimingApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('claudeExpandedDetectApplied')) { localStorage.setItem('karaokeMode', 'claude'); localStorage.setItem('claudeExpandedDetectApplied', 'true'); } } catch (error) {}
try { if (!localStorage.getItem('claudeDeathInjuryApplied')) { localStorage.setItem('karaokeMode', 'claude'); localStorage.setItem('claudeDeathInjuryApplied', 'true'); } } catch (error) {}
const appSettings = {
  theme: localStorage.getItem('appTheme') || 'vibe',
  karaokeMode: localStorage.getItem('karaokeMode') || 'normal',
  waveDiversity: localStorage.getItem('waveDiversity') || 'favorite',
  waveMood: localStorage.getItem('waveMood') || 'all',
  waveLanguage: localStorage.getItem('waveLanguage') || 'any',
  waveSkipKnown: localStorage.getItem('waveSkipKnown') === 'true',
  whisperSelf: localStorage.getItem('whisperSelf') === 'true',
  whisperAll: localStorage.getItem('whisperAll') === 'true'
};
function updateNavIndicator() {
  const nav = document.querySelector('.rail nav');
  const indicator = document.querySelector('.nav-indicator');
  const active = nav ? nav.querySelector('.nav.active') : null;
  if (!nav || !indicator || !active || appSettings.theme !== 'minimal') {
    if (indicator) indicator.style.opacity = '0';
    return;
  }
  indicator.style.width = active.offsetWidth + 'px';
  indicator.style.height = active.offsetHeight + 'px';
  indicator.style.transform = 'translate(' + active.offsetLeft + 'px,' + active.offsetTop + 'px)';
  indicator.style.opacity = '1';
}
function applyAppSettings() {
  document.body.dataset.theme = appSettings.theme;
  karaokeOverlay.dataset.mode = appSettings.karaokeMode;
  const claudeBadge = document.getElementById('claudeTheme');
  if (claudeBadge && appSettings.karaokeMode !== 'claude') { claudeBadge.hidden = true; claudeEffectKey = ''; clearClaudeEffects(); }
  localStorage.setItem('appTheme', appSettings.theme);
  localStorage.setItem('karaokeMode', appSettings.karaokeMode);
  localStorage.setItem('waveDiversity', appSettings.waveDiversity);
  localStorage.setItem('waveMood', appSettings.waveMood);
  localStorage.setItem('waveLanguage', appSettings.waveLanguage);
  localStorage.setItem('waveSkipKnown', String(Boolean(appSettings.waveSkipKnown)));
  const waveSkipKnownToggle = document.getElementById('waveSkipKnownToggle');
  if (waveSkipKnownToggle) waveSkipKnownToggle.checked = Boolean(appSettings.waveSkipKnown);

  localStorage.setItem('whisperSelf', String(Boolean(appSettings.whisperSelf)));
  localStorage.setItem('whisperAll', String(Boolean(appSettings.whisperAll)));
  const whisperSelfToggle = document.getElementById('whisperSelfToggle');
  if (whisperSelfToggle) whisperSelfToggle.checked = Boolean(appSettings.whisperSelf);
  const whisperAllToggle = document.getElementById('whisperAllToggle');
  if (whisperAllToggle) whisperAllToggle.checked = Boolean(appSettings.whisperAll);
  const whisperAllWrap = document.getElementById('whisperAllWrap');
  if (whisperAllWrap) whisperAllWrap.hidden = !appSettings.whisperSelf;
  const whisperSelectionStatus = document.getElementById('whisperSelectionStatus');
  if (whisperSelectionStatus) whisperSelectionStatus.textContent = 'Всегда разбирать: ' + whisperAlwaysIds.size + ' · Никогда: ' + whisperNeverIds.size + '. Выбор отдельных треков меняется по правой кнопке мыши на треке.';
  document.querySelectorAll('[data-pref]').forEach(function (button) {
    const active = appSettings[button.dataset.pref] === button.dataset.value;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  requestAnimationFrame(updateNavIndicator);
}
document.querySelectorAll('[data-pref]').forEach(function (button) {
  button.addEventListener('click', function () {
    const pref = button.dataset.pref;
    appSettings[pref] = button.dataset.value;
    applyAppSettings();
    if (pref === 'karaokeMode' && karaokeLines.length) renderKaraoke(queue[current]);
    if (pref.indexOf('wave') === 0) { try { if (pref === 'waveMood') oceanSettings.mood = appSettings.waveMood; if (pref === 'waveDiversity') oceanSettings.diversity = appSettings.waveDiversity; if (pref === 'waveLanguage') oceanSettings.language = appSettings.waveLanguage; oceanSave(); } catch (error) {} if (typeof oceanActive !== 'undefined' && oceanActive) restartOceanWithSettings(0); else if (waveActive) refreshWaveAfterSettings(); else applyWaveSettings(); }
  });
});

const waveSkipKnownToggle = document.getElementById('waveSkipKnownToggle');
if (waveSkipKnownToggle) {
  waveSkipKnownToggle.addEventListener('change', async function () {
    appSettings.waveSkipKnown = Boolean(waveSkipKnownToggle.checked); try { oceanSettings.skipKnown = appSettings.waveSkipKnown; oceanSave(); } catch (error) {}
    applyAppSettings();
    if (appSettings.waveSkipKnown) {
      const known = await refreshKnownWaveTracks(true);
      if (waveActive) {
        queue = queue.slice(0, current + 1).concat(queue.slice(current + 1).filter(function (track) {
          return !known.has(String(track.id)) && !known.has(waveTrackKey(track)) && !known.has(String(track.fullId || '').split(':')[0]);
        }));
        renderMain();
        if (queue.length - current < 12) await appendWaveTracks(24);
        accountStatus.textContent = 'Моя волна пропускает известные треки';
      }
    } else if (waveActive) {
      accountStatus.textContent = 'Вайб-океан играет';
    }
  });
}
document.querySelectorAll('.nav,[data-goto]').forEach(function (button) {
  button.addEventListener('click', function () { requestAnimationFrame(updateNavIndicator); });
});
window.addEventListener('resize', updateNavIndicator);
const waveSettingsOpen = document.getElementById('waveSettingsOpen');
if (waveSettingsOpen) waveSettingsOpen.addEventListener('click', function () {
  openModal();
  setTimeout(function () { const target = document.getElementById('waveSettings'); if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 80);
});
function firstArtist(track) {
  if (!track) return null;
  if (track.artists && track.artists.length) return track.artists[0];
  return track.artist ? { name: track.artist } : null;
}
function collectArtistTracks(data) {
  const found = [];
  const seen = new Set();
  function walk(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (value.id && value.title && Array.isArray(value.artists)) {
      const track = trackFromApi(value);
      if (track && !seen.has(String(track.id))) { seen.add(String(track.id)); found.push(track); }
      return;
    }
    Object.keys(value).forEach(function (key) {
      if (key === 'tracks' || key === 'popularTracks' || key === 'sequence' || key === 'result') walk(value[key]);
    });
  }
  walk(data);
  return found;
}
function collectArtistAlbums(data) {
  const found = [];
  const seen = new Set();
  function walk(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (value.id && value.title && (value.coverUri || value.trackCount !== undefined) && !value.durationMs) {
      if (!seen.has(String(value.id))) { seen.add(String(value.id)); found.push(value); }
      return;
    }
    Object.keys(value).forEach(function (key) { if (key === 'albums' || key === 'directAlbums' || key === 'result') walk(value[key]); });
  }
  walk(data);
  return found;
}
async function resolveArtist(artist) {
  if (artist && artist.id) return artist;
  const name = artist && artist.name ? artist.name : '';
  if (!name || !isReal()) return artist;
  const data = await api('/search?text=' + encodeURIComponent(name) + '&type=artist&page=0');
  const results = data && data.artists && Array.isArray(data.artists.results) ? data.artists.results : [];
  const found = results[0];
  return found ? { id: found.id, name: found.name || name, cover: coverUrl(found.cover && found.cover.uri) } : artist;
}
async function openArtist(artist) {
  if (!artist || !artist.name) return;
  if (!isReal()) return openModal();
  showView('artist');
  requestAnimationFrame(updateNavIndicator);
  document.getElementById('artistName').textContent = artist.name;
  document.getElementById('artistMeta').textContent = 'Загружаю треки артиста';
  paintCover(document.getElementById('artistCover'), { title: artist.name, cover: artist.cover || '' });
  renderEmpty(document.getElementById('artistTrackList'), 'Загружаю треки артиста.');
  renderEmpty(document.getElementById('artistAlbums'), 'Загружаю альбомы артиста.');
  try {
    const resolved = await resolveArtist(artist);
    if (!resolved || !resolved.id) throw new Error('artist not found');
    document.getElementById('artistName').textContent = resolved.name;
    const results = await Promise.allSettled([
      api('/artists/' + resolved.id + '/brief-info'),
      api('/artists/' + resolved.id + '/tracks?page=0&page-size=50'),
      api('/artists/' + resolved.id + '/direct-albums?page=0&page-size=24')
    ]);
    const brief = results[0].status === 'fulfilled' ? results[0].value : null;
    const briefArtist = brief && brief.artist ? brief.artist : null;
    if (briefArtist) {
      document.getElementById('artistName').textContent = briefArtist.name || resolved.name;
      paintCover(document.getElementById('artistCover'), { title: briefArtist.name || resolved.name, cover: coverUrl(briefArtist.cover && briefArtist.cover.uri) || resolved.cover || '' });
    }
    artistTracks = collectArtistTracks(results[1].status === 'fulfilled' ? results[1].value : null);
    if (!artistTracks.length) artistTracks = collectArtistTracks(brief);
    const albums = collectArtistAlbums(results[2].status === 'fulfilled' ? results[2].value : null);
    document.getElementById('artistMeta').textContent = artistTracks.length ? artistTracks.length + ' популярных треков в подборке' : 'Популярные треки не нашлись';
    renderList(document.getElementById('artistTrackList'), artistTracks, 'У артиста пока не нашлось доступных треков.');
    renderCards(document.getElementById('artistAlbums'), albums.map(albumCard), 'Альбомы артиста не нашлись.');
  } catch (error) {
    document.getElementById('artistMeta').textContent = 'Не удалось загрузить страницу артиста';
    renderEmpty(document.getElementById('artistTrackList'), 'Не удалось загрузить треки артиста. Попробуйте ещё раз.');
    renderEmpty(document.getElementById('artistAlbums'), 'Альбомы артиста не загрузились.');
  }
}
document.getElementById('artistBack').addEventListener('click', function () { showView('home'); requestAnimationFrame(updateNavIndicator); });
document.getElementById('artistPlayAll').addEventListener('click', function () {
  if (!artistTracks.length) return;
  waveActive = false;
  queue = artistTracks.slice();
  loadTrack(0, true);
});
document.getElementById('nowArtist').addEventListener('click', function () { openArtist(firstArtist(queue[current])); });
document.getElementById('karaokeArtist').addEventListener('click', function () {
  karaokeOverlay.hidden = true;
  if (karaokeFrame) cancelAnimationFrame(karaokeFrame);
  karaokeFrame = null;
  openArtist(firstArtist(queue[current]));
});
document.getElementById('lyricsArtist').addEventListener('click', function () {
  lyricsPanel.hidden = true;
  openArtist(firstArtist(queue[current]));
});


function detectLyricsTextLanguage(text) {
  const value = String(text || '').replace(/\[[^\]]*\]/g, ' ').replace(/<[^>]*>/g, ' ');
  const cyrillic = (value.match(/[а-яё]/gi) || []).length;
  const latin = (value.match(/[a-z]/gi) || []).length;
  const total = cyrillic + latin;
  if (total < 30) return 'unknown';
  if (cyrillic / total >= 0.45) return 'ru';
  if (latin / total >= 0.65) return 'en';
  return 'unknown';
}
async function detectActualWaveLanguage(raw, track) {
  if (!track) return 'unknown';
  const rawKey = String(track.rawId || track.id || '');
  const key = rawKey.indexOf('sc:') === 0 ? rawKey : rawKey.split(':')[0];
  if (key && waveActualLanguageCache.has(key)) return waveActualLanguageCache.get(key);
  let detected = 'unknown';
  try {
    if (window.desktopAPI && window.desktopAPI.getTrackLyricsText && token()) {
      const text = await window.desktopAPI.getTrackLyricsText(token(), track);
      detected = detectLyricsTextLanguage(text);
    }
  } catch (error) {}
  if (detected === 'unknown' && detectWaveTrackLanguage(raw, track) === 'without-words') detected = 'without-words';
  if (key && detected !== 'unknown') {
    waveActualLanguageCache.set(key, detected);
    try {
      const stored = {};
      Array.from(waveActualLanguageCache.entries()).slice(-2000).forEach(function (entry) { stored[entry[0]] = entry[1]; });
      localStorage.setItem('waveActualLanguageCache', JSON.stringify(stored));
    } catch (error) {}
  }
  return detected;
}
async function filterWaveTracksByActualLanguage(tracks, allowUnknown) {
  const wanted = appSettings.waveLanguage;
  if (!wanted || wanted === 'any' || !tracks.length) return tracks;
  const keep = new Array(tracks.length).fill(false);
  let cursor = 0;
  async function worker() {
    while (cursor < tracks.length) {
      const index = cursor++;
      let detected = 'unknown'; try { detected = await withTimeout(detectActualWaveLanguage(null, tracks[index]), 1200); } catch (error) {}
      if (detected !== 'unknown') tracks[index].actualLanguage = detected; keep[index] = detected === wanted || (allowUnknown && detected === 'unknown');
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(6, tracks.length); i++) workers.push(worker());
  await Promise.all(workers);
  return tracks.filter(function (track, index) { return keep[index]; });
}
function detectWaveTrackLanguage(raw, track) {
  const parts = [];
  const explicit = [];
  function addPart(value) { if (typeof value === 'string' && value) parts.push(value); }
  function addExplicit(value) { if (typeof value === 'string' && value) explicit.push(value.toLowerCase()); }
  if (track) {
    addPart(track.title);
    addPart(track.artist);
    addPart(track.albumTitle);
    addPart(track.album);
    addPart(track.genre);
    addPart(track.tagList);
    addExplicit(track.language);
    addExplicit(track.genre);
    addExplicit(track.tagList);
    if (Array.isArray(track.artists)) track.artists.forEach(function (artist) { addPart(artist && artist.name); });
  }
  if (raw) {
    addPart(raw.title);
    addPart(raw.version);
    addPart(raw.genre);
    addExplicit(raw.language);
    addExplicit(raw.lyricsLanguage);
    addExplicit(raw.genre);
    if (raw.lyricsInfo) { addExplicit(raw.lyricsInfo.language); addExplicit(raw.lyricsInfo.lyricsLanguage); }
    if (Array.isArray(raw.artists)) raw.artists.forEach(function (artist) { addPart(artist && artist.name); if (artist && Array.isArray(artist.genres)) artist.genres.forEach(addExplicit); });
    if (Array.isArray(raw.albums)) raw.albums.forEach(function (album) { if (!album) return; addPart(album.title); addPart(album.genre); addExplicit(album.language); addExplicit(album.genre); });
  }
  const explicitText = explicit.join(' ');
  const text = parts.join(' ');
  const allText = (explicitText + ' ' + text).toLowerCase();
  if (/(without[-_ ]words|no[-_ ]words|instrumental|без слов|минус|караоке|karaoke)/.test(allText)) return 'without-words';
  if (/(^|[^a-z])(russian|rus|ru)([^a-z]|$)/.test(explicitText)) return 'ru';
  if (/(^|[^a-z])(english|foreign|eng|en)([^a-z]|$)/.test(explicitText)) return 'en';
  const cyrillic = (text.match(/[а-яё]/gi) || []).length;
  const latin = (text.match(/[a-z]/gi) || []).length;
  if (cyrillic >= 2) return 'ru';
  if (latin >= 3) return 'en';
  return 'unknown';
}
function waveLanguageMatches(raw, track) {
  const wanted = appSettings.waveLanguage;
  if (!wanted || wanted === 'any') return true;
  return detectWaveTrackLanguage(raw, track) === wanted;
}

async function applyWaveSettings() {
  if (waveSettingsPromise) return waveSettingsPromise;
  waveSettingsPromise = applyWaveSettingsOnce().finally(function () { waveSettingsPromise = null; });
  return waveSettingsPromise;
}

async function applyWaveSettingsOnce() {
  const waveSettingsSignature = 'v3|' + [appSettings.waveLanguage, appSettings.waveMood, appSettings.waveDiversity].join('|');
  try { if (localStorage.getItem('waveSettingsApplied') === waveSettingsSignature) return true; } catch (error) {}
  const variants = {
    language: { any: ['any', 'all'], ru: ['russian', 'ru', 'rus'], en: ['english', 'foreign', 'en', 'eng'], 'without-words': ['without-words', 'without_words', 'instrumental', 'no-words'] },
    moodEnergy: { all: ['all', 'any'], active: ['active', 'energetic'], fun: ['fun', 'happy'], calm: ['calm', 'relaxed'], sad: ['sad'] },
    diversity: { favorite: ['favorite', 'favourite', 'favorites'], popular: ['popular'], discover: ['discover', 'discovery', 'new'] }
  };
  const wanted = {
    language: variants.language[appSettings.waveLanguage] || [appSettings.waveLanguage],
    moodEnergy: variants.moodEnergy[appSettings.waveMood] || [appSettings.waveMood],
    diversity: variants.diversity[appSettings.waveDiversity] || [appSettings.waveDiversity]
  };
  function valuesOf(node) {
    if (!node) return [];
    if (typeof node === 'string') return [node];
    if (Array.isArray(node)) {
      const out = [];
      node.forEach(function (item) { valuesOf(item).forEach(function (value) { out.push(value); }); });
      return out;
    }
    if (typeof node === 'object') {
      const out = [];
      ['value', 'id', 'name', 'key'].forEach(function (key) { if (typeof node[key] === 'string') out.push(node[key]); });
      ['possibleValues', 'values', 'options', 'allowedValues'].forEach(function (key) { valuesOf(node[key]).forEach(function (value) { out.push(value); }); });
      return out;
    }
    return [];
  }
  function findSettings(node, depth) {
    if (!node || typeof node !== 'object' || depth > 6) return null;
    const keys = ['language', 'moodEnergy', 'diversity'].filter(function (key) { return Object.prototype.hasOwnProperty.call(node, key); });
    if (keys.length >= 2) return node;
    const children = Array.isArray(node) ? node : Object.keys(node).map(function (key) { return node[key]; });
    for (let i = 0; i < children.length; i++) {
      const found = findSettings(children[i], depth + 1);
      if (found) return found;
    }
    return null;
  }
  let schema = null;
  try {
    const probe = await api('/rotor/station/user:onyourwave/tracks?settings2=true');
    schema = findSettings(probe, 0);
  } catch (error) {}
  const payload = {};
  ['language', 'moodEnergy', 'diversity'].forEach(function (key) {
    const possible = schema ? valuesOf(schema[key]) : [];
    const match = wanted[key].find(function (value) { return possible.indexOf(value) !== -1; });
    payload[key] = match || wanted[key][0];
  });
  if (schema) {
    const already = ['language', 'moodEnergy', 'diversity'].every(function (key) {
      const node = schema[key];
      const current = node && typeof node === 'object' && typeof node.value === 'string' ? node.value : (typeof node === 'string' ? node : null);
      return current === payload[key];
    });
    if (already) { try { localStorage.setItem('waveSettingsApplied', waveSettingsSignature); } catch (error) {} return true; }
  }
  const form = 'language=' + encodeURIComponent(payload.language) + '&moodEnergy=' + encodeURIComponent(payload.moodEnergy) + '&diversity=' + encodeURIComponent(payload.diversity);
  const json = JSON.stringify(payload);
  const attempts = [
    ['/rotor/station/user:onyourwave/settings2', form],
    ['/rotor/station/user:onyourwave/settings', form],
    ['/rotor/station/user:onyourwave/settings2', json],
    ['/rotor/station/user:onyourwave/settings', json],
    ['/rotor/station/user:onyourwave/settings2?' + form, null]
  ];
  for (let i = 0; i < attempts.length; i++) {
    try { await api(attempts[i][0], 'POST', attempts[i][1]); try { localStorage.setItem('waveSettingsApplied', waveSettingsSignature); } catch (error) {} return true; } catch (error) {}
  }
  return false;
}

async function fetchWaveBatch(target, append, options) {
  const requestedTarget = target;
  if (appSettings.waveLanguage && appSettings.waveLanguage !== 'any') target = Math.min(14, target + 6);
  options = options || {};
  const baseSeen = new Set();
  const historySeen = new Set();
  const knownSeen = new Set();
  function addSeen(set, value) {
    if (value === null || value === undefined || value === '') return;
    const text = String(value);
    set.add(text);
    set.add(text.split(':')[0]);
  }
  waveHistoryIds.slice(0, 250).forEach(function (id) { addSeen(historySeen, id); });
  if (!options.ignoreExclude) waveExcludeIds.forEach(function (id) { addSeen(baseSeen, id); });
  if ((append || waveActive) && !options.ignoreQueue) queue.forEach(function (track) { addSeen(baseSeen, track.id); addSeen(baseSeen, track.rawId); addSeen(baseSeen, track.fullId); });
  if (appSettings.waveSkipKnown) {
    playedTrackIds.forEach(function (id) { addSeen(knownSeen, id); });
    waveHistoryIds.forEach(function (id) { addSeen(knownSeen, id); });
    likedIds.forEach(function (id) { addSeen(knownSeen, id); });
    likedTracks.forEach(function (track) { addKnownTrack(knownSeen, track); });
    waveLibraryKnownIds.forEach(function (id) { addSeen(knownSeen, id); });
    refreshKnownWaveTracks(false).catch(function () {});
  }
  const collected = [];
  const artistCounts = {};
  const maxRounds = options.maxRounds ? options.maxRounds : 10;
  const budgetMs = options.budgetMs ? options.budgetMs : 15000;
  const fetchStartedAt = Date.now();
  const lastYandexTrack = queue.slice().reverse().find(function (item) { return item && item.source !== 'soundcloud'; });
  let lastId = append && lastYandexTrack ? String(lastYandexTrack.rawId || lastYandexTrack.id).split(':')[0] : (waveSeedId || (options.ignoreHistory ? null : (waveHistoryIds[0] && String(waveHistoryIds[0]).indexOf('sc:') !== 0 ? String(waveHistoryIds[0]).split(':')[0] : null)));
  let lastSignature = '';
  let repeated = 0;
  let errors = 0;
  let emptyRounds = 0;
  for (let round = 0; round < maxRounds && collected.length < target; round++) {
    if (round > 0 && Date.now() - fetchStartedAt >= budgetMs) break;
    let result = null;
    try {
      result = await api('/rotor/station/' + waveStation + '/tracks?settings2=true' + (lastId ? '&queue=' + encodeURIComponent(lastId) : ''));
    } catch (error) {
      errors++;
      if (collected.length || errors >= 3) break;
      await new Promise(function (resolve) { setTimeout(resolve, 350); });
      continue;
    }
    if (result && result.batchId) waveBatchId = result.batchId;
    const sequence = result && (result.sequence || result.tracks) ? (result.sequence || result.tracks) : [];
    if (!sequence.length) {
      emptyRounds++;
      if (emptyRounds >= 2) break;
      continue;
    }
    emptyRounds = 0;
    const signature = sequence.map(function (item) { const raw = item && item.track ? item.track : item; return raw && raw.id ? String(raw.id) : ''; }).join(',');
    if (signature && signature === lastSignature) repeated++; else repeated = 0;
    lastSignature = signature;
    const lastRaw = sequence[sequence.length - 1] && sequence[sequence.length - 1].track ? sequence[sequence.length - 1].track : sequence[sequence.length - 1];
    if (lastRaw && lastRaw.id) lastId = String(lastRaw.id).split(':')[0];
    if (repeated >= 2) {
      if (lastRaw && lastRaw.id) {
        await Promise.race([sendWaveFeedback('skip', { id: lastRaw.id, rawId: lastRaw.id, waveBatchId: result && result.batchId }, 0), new Promise(function (resolve) { setTimeout(resolve, 600); })]);
      }
      repeated = 0;
      lastSignature = '';
      continue;
    }
    const relaxUnknown = Boolean(options.allowUnknownLanguage) || round >= 6;
    const relaxKnown = Boolean(options.ignoreSkipKnown) || round >= 14;
    const relaxHistory = Boolean(options.ignoreHistory) || round >= 20;
    const artistLimit = round >= 12 ? 99 : 3;
    sequence.forEach(function (item) {
      const raw = item && item.track ? item.track : item;
      if (raw && raw.id) lastId = String(raw.id).split(':')[0];
      const track = trackFromApi(raw);
      if (!track) return;
      if (raw && raw.id) track.rawId = raw.id;
      if (result && result.batchId) track.waveBatchId = result.batchId;
      const wantedLanguage = appSettings.waveLanguage;
      if (wantedLanguage && wantedLanguage !== 'any') {
        const detectedLanguage = detectWaveTrackLanguage(raw, track);
        if (detectedLanguage !== wantedLanguage && !(relaxUnknown && detectedLanguage === 'unknown')) return;
      }
      const keys = [waveTrackKey(track), String(track.id), String(track.fullId || '').split(':')[0]];
      if (keys.some(function (key) { return baseSeen.has(key); })) return;
      if (!relaxHistory && keys.some(function (key) { return historySeen.has(key); })) return;
      if (!relaxKnown && keys.some(function (key) { return knownSeen.has(key); })) return;
      const artistKey = String(track.artist || '').toLowerCase();
      if (artistKey && (artistCounts[artistKey] || 0) >= artistLimit) return;
      artistCounts[artistKey] = (artistCounts[artistKey] || 0) + 1;
      keys.forEach(function (key) { addSeen(baseSeen, key); });
      collected.push(track);
    });
  }
  const languageChecked = await filterWaveTracksByActualLanguage(collected, Boolean(options && options.allowUnknownLanguage));
  return languageChecked.slice(0, requestedTarget);
}


async function appendWaveTracks(target) {
  if (!waveActive || waveFetching) return 0;
  waveFetching = true;
  try {
    let more = await fetchWaveBatch(target || 16, true, { maxRounds: 10, budgetMs: 10000 });
    if (!more.length) more = await fetchWaveBatch(target || 16, true, { maxRounds: 16, budgetMs: 15000, allowUnknownLanguage: !(appSettings.waveLanguage && appSettings.waveLanguage !== 'any'), ignoreSkipKnown: true, ignoreHistory: true, ignoreExclude: true });
    if (more.length) { queue = queue.concat(more); renderMain(); }
    return more.length;
  } finally { waveFetching = false; }
}

async function refreshWaveAfterSettings() {
  if (oceanActive && waveActive) { queue = queue.slice(0, current + 1); renderMain(); await appendWaveTracks(20); accountStatus.textContent = 'Вайб-океан играет с новыми настройками'; return; }
  const appliedPromise = applyWaveSettings();
  if (!waveActive) return;
  const currentTrack = queue[current];

  let currentMatches = true;
  if (currentTrack && appSettings.waveLanguage && appSettings.waveLanguage !== 'any' && !currentTrack.waveSeed) {
    let detectedCurrentLanguage = 'unknown';
    try { detectedCurrentLanguage = await detectActualWaveLanguage(null, currentTrack); } catch (error) {}
    currentMatches = detectedCurrentLanguage === appSettings.waveLanguage || detectedCurrentLanguage === 'unknown';
  }
  queue.slice(current + 1).forEach(function (track) { waveExcludeIds.add(waveTrackKey(track)); waveExcludeIds.add(String(track.id)); });
  if (waveExcludeIds.size > 1000) waveExcludeIds = new Set(Array.from(waveExcludeIds).slice(-1000));
  queue = queue.slice(0, current + 1);
  renderMain();
  sendWaveFeedback('radioStarted', queue[current], 0);
  await Promise.race([appliedPromise, new Promise(function (resolve) { setTimeout(resolve, 1200); })]);
  if (!currentMatches) {
    accountStatus.textContent = 'подбираю треки по выбранному языку';
    const tracks = await fetchWaveBatch(6, true, { maxRounds: 24, budgetMs: 15000 });
    if (tracks.length) {
      setQueue(tracks, 'Моя волна', true, true);
      accountStatus.textContent = 'Вайб-океан играет с новыми настройками';
      appendWaveTracks(24);
      return;
    }
  }
  appendWaveTracks(24);
  accountStatus.textContent = 'Вайб-океан играет с новыми настройками';
}

async function loadWave() {
  // waveFastLoad
  if (!isReal()) return openModal();
  waveStation = 'user:onyourwave';
  waveSeedId = null;
  showView('home');
  accountStatus.textContent = 'загружаю Мою волну';
  try {
    const reserveSignature = [appSettings.waveLanguage, appSettings.waveMood, appSettings.waveDiversity, String(Boolean(appSettings.waveSkipKnown))].join('|');
    const reserveTracks = JSON.parse(localStorage.getItem('waveReserveTracks') || '[]');
    if (localStorage.getItem('waveReserveSettings') === reserveSignature && Array.isArray(reserveTracks) && reserveTracks.length >= 3) {
      localStorage.removeItem('waveReserveTracks');
      ['shuffleBtn', 'repeatBtn'].forEach(function (id) { const btn = document.getElementById(id); if (btn) { btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); } });
      sendWaveFeedback('radioStarted', reserveTracks[0], 0);
      setQueue(reserveTracks.slice(0, 12), 'Моя волна', true, true);
      accountStatus.textContent = 'Вайб-океан играет';
      appendWaveTracks(24);
      return;
    }
  } catch (error) {}
  if (waveActive) queue.forEach(function (track) { waveExcludeIds.add(waveTrackKey(track)); waveExcludeIds.add(String(track.id)); });
  if (waveExcludeIds.size > 1000) waveExcludeIds = new Set(Array.from(waveExcludeIds).slice(-1000));
  await Promise.race([applyWaveSettings(), new Promise(function (resolve) { setTimeout(resolve, 600); })]);
  let tracks = await fetchWaveBatch(appSettings.waveLanguage === 'any' ? 6 : 3, false, { maxRounds: 5, budgetMs: 4000 });
  if (!tracks.length) tracks = await fetchWaveBatch(6, false, { maxRounds: 6, budgetMs: 4500, allowUnknownLanguage: !(appSettings.waveLanguage && appSettings.waveLanguage !== 'any'), ignoreSkipKnown: true, ignoreHistory: true, ignoreExclude: true, ignoreQueue: true });
  if (!tracks.length) tracks = await fetchWaveBatch(6, false, { maxRounds: 8, budgetMs: 5000, allowUnknownLanguage: !(appSettings.waveLanguage && appSettings.waveLanguage !== 'any'), ignoreSkipKnown: true, ignoreHistory: true, ignoreExclude: true, ignoreQueue: true }); // резервная проверка языка
  if (!tracks.length) {
    accountStatus.textContent = queue[current] && loadedAudioTrackId === String(queue[current].id) && !audio.paused ? 'Вайб-океан играет' : 'не удалось загрузить волну';
    return;
  }
  ['shuffleBtn', 'repeatBtn'].forEach(function (id) { const btn = document.getElementById(id); if (btn) { btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); } });
  await Promise.race([sendWaveFeedback('radioStarted', tracks[0], 0), new Promise(function (resolve) { setTimeout(resolve, 600); })]);
  setQueue(tracks, 'Моя волна', true, true);
  accountStatus.textContent = 'Вайб-океан играет';
  appendWaveTracks(24);
}


function showTrackWaveMenu(event, track) {
  const old = document.querySelector('.track-wave-menu');
  if (old) old.remove();
  const menu = document.createElement('div');
  menu.className = 'track-wave-menu';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'track-wave-btn track-wave-menu-btn';
  const label = document.createElement('span');
  label.className = 'track-wave-label';
  label.textContent = '✦ Вайб-океан по треку';
  btn.appendChild(label);
  btn.addEventListener('click', function (clickEvent) { clickEvent.stopPropagation(); menu.remove(); loadWaveByTrack(track); });
  menu.appendChild(btn);
  const hint = document.createElement('div');
  hint.className = 'track-menu-hint';
  hint.textContent = appSettings.whisperSelf ? 'Разбор текста через Whisper' : 'Разбор Whisper выключен в настройках, выбор сохранится';
  menu.appendChild(hint);
  function addSelectionButton(mode, text) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'track-menu-item';
    function refresh() {
      const key = whisperTrackKey(track);
      const active = mode === 'always' ? whisperAlwaysIds.has(key) : whisperNeverIds.has(key);
      item.textContent = (active ? '✓ ' : '○ ') + text;
      item.setAttribute('aria-pressed', String(active));
    }
    refresh();
    item.addEventListener('click', function (clickEvent) {
      clickEvent.preventDefault();
      clickEvent.stopPropagation();
      const key = whisperTrackKey(track);
      const active = mode === 'always' ? whisperAlwaysIds.has(key) : whisperNeverIds.has(key);
      setWhisperSelection(track, active ? null : mode);
      refresh();
      accountStatus.textContent = active ? 'выбор разбора Whisper сброшен' : (mode === 'always' ? 'трек всегда будет разбираться через Whisper' : 'трек никогда не будет разбираться через Whisper');
    });
    menu.appendChild(item);
  }
  addSelectionButton('always', 'Всегда разбирать самостоятельно');
  addSelectionButton('never', 'Никогда не разбирать самостоятельно');
  document.body.appendChild(menu);
  menu.addEventListener('click', function (clickEvent) { clickEvent.stopPropagation(); });
  menu.style.left = Math.max(12, Math.min(event.clientX, window.innerWidth - 340)) + 'px';
  menu.style.top = Math.max(12, Math.min(event.clientY, window.innerHeight - 280)) + 'px';
  setTimeout(function () {
    document.addEventListener('click', function closeMenu() { menu.remove(); document.removeEventListener('click', closeMenu); });
  }, 0);
}

async function loadWaveByTrack(track) {
  if (!isReal()) return openModal();
  if (!track) return;
  oceanActive = false;
  const seedId = String(track.rawId || track.id || '').split(':')[0];
  if (!seedId) return;
  showView('home');
  accountStatus.textContent = 'загружаю океан по треку';
  waveStation = 'track:' + seedId;
  waveSeedId = seedId;
  let tracks = await fetchWaveBatch(6, false, { maxRounds: 16, budgetMs: 10000 });
  if (!tracks.length) {
    waveStation = 'user:onyourwave';
    waveSeedId = seedId;
    tracks = await fetchWaveBatch(6, false, { maxRounds: 16, budgetMs: 10000 });
  }
  if (!tracks.length) tracks = await fetchWaveBatch(6, false, { maxRounds: 16, budgetMs: 10000, allowUnknownLanguage: !(appSettings.waveLanguage && appSettings.waveLanguage !== 'any'), ignoreSkipKnown: true, ignoreHistory: true, ignoreExclude: true, ignoreQueue: true });
  const seen = new Set([String(track.id), seedId]);
  const queueTracks = [Object.assign({}, track, { waveSeed: true })].concat(tracks.filter(function (item) { return item && !seen.has(String(item.id)) && !seen.has(String(item.rawId || '')); }));
  if (queueTracks.length < 2) {
    accountStatus.textContent = 'не удалось загрузить океан по треку';
    return;
  }
  ['shuffleBtn', 'repeatBtn'].forEach(function (id) { const btn = document.getElementById(id); if (btn) { btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); } });
  await Promise.race([sendWaveFeedback('radioStarted', track, 0), new Promise(function (resolve) { setTimeout(resolve, 600); })]);
  setQueue(queueTracks, 'Вайб-океан по треку', true, true);
  appendWaveTracks(24);
  accountStatus.textContent = 'Вайб-океан по треку играет';
}

async function nextTrack(autoplay, reason) {
  if (!queue.length) return;
  if (current < 0) { loadTrack(0, autoplay !== false); return; }
  if (waveActive) {
    const previousTrack = queue[current];
    if (previousTrack && waveStartedTrackId === waveTrackKey(previousTrack)) {
      await sendWaveFeedback(reason || waveFinishType || 'skip', previousTrack, audio.currentTime || 0);
      waveStartedTrackId = null;
      waveFinishType = null;
    }
    if (current >= queue.length - 6) { if (waveFetching) { const waitStartedAt = Date.now(); while (waveFetching && Date.now() - waitStartedAt < 6000) await new Promise(function (resolve) { setTimeout(resolve, 150); }); } if (current >= queue.length - 6) await appendWaveTracks(24); }
    let next = current + 1;
    if (next >= queue.length) { await appendWaveTracks(24); next = current + 1; }
    if (next >= queue.length) { await loadWave(); return; }
    loadTrack(next, autoplay !== false);
    return;
  }
  const shuffle = document.getElementById('shuffleBtn').classList.contains('on');
  let next = current + 1;
  if (shuffle && queue.length > 1) {
    do { next = Math.floor(Math.random() * queue.length); } while (next === current);
  }
  loadTrack(next, autoplay !== false);
}
function renderKaraoke(track, message) {
  
  document.getElementById('karaokeTitle').textContent = track ? track.title : 'Текст трека';
  document.getElementById('karaokeArtist').textContent = track ? track.artist : 'Яндекс Музыка';
  paintCover(document.getElementById('karaokeCover'), track);
  const bg = document.getElementById('karaokeBg');
  bg.style.backgroundImage = track && track.cover ? 'url(' + String.fromCharCode(34) + track.cover + String.fromCharCode(34) + ')' : 'linear-gradient(140deg, #312e81, #7c2d12)';
  karaokeOverlay.dataset.mode = appSettings.karaokeMode;
  karaokeLinesEl.innerHTML = '';
  karaokeIndex = -1;
  karaokeLastStarted = -1;
  if (!karaokeLines.length) {
    const empty = document.createElement('div');
    empty.className = 'karaoke-message';
    empty.textContent = message || 'Текст этого трека сейчас недоступен.';
    karaokeLinesEl.appendChild(empty);
    return;
  }
  karaokeLines.forEach(function (line, lineIndex) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'k-line';
    button.dataset.index = lineIndex;
    const claudeTheme = detectClaudeTheme(line.text);
    button.classList.add('claude-' + claudeTheme.key);
    button.dataset.claudeTheme = claudeTheme.key;
    button.dataset.claudeLabel = claudeTheme.label;
    (line.words || []).forEach(function (word, wordIndex) {
      const wordEl = document.createElement('span');
      wordEl.className = 'k-word';
      wordEl.dataset.index = wordIndex;
      wordEl.style.setProperty('--claude-index', wordIndex);
      wordEl.style.setProperty('--claude-duration', Math.max(0.3, Math.min(1.15, (word.end - word.start) * 1.15)).toFixed(2) + 's');
      wordEl.dataset.start = word.start;
      wordEl.dataset.end = word.end;
      if (appSettings.karaokeMode === 'typing' || appSettings.karaokeMode === 'claude') {
        const letters = Array.from(word.text);
        letters.forEach(function (letter, letterIndex) {
          const letterEl = document.createElement('span');
          letterEl.className = 'k-letter';
          letterEl.textContent = letter;
          const span = Math.max(0.05, word.end - word.start);
          letterEl.dataset.start = word.start + span * letterIndex / Math.max(1, letters.length);
          letterEl.dataset.end = word.start + span * (letterIndex + 1) / Math.max(1, letters.length);
          letterEl.style.setProperty('--letter-index', letterIndex);
          wordEl.appendChild(letterEl);
        });
      } else {
        wordEl.textContent = word.text;
      }
      button.appendChild(wordEl);
      button.appendChild(document.createTextNode(' '));
    });
    button.addEventListener('click', async function () {
      const track = queue[current];
      if (track) await ensureLyricsSynchronized(track);
      if (queue[current] !== track) return;
      audio.currentTime = Math.max(0, line.start + 0.01);
      ensureAudioGraph();
      if (audio.paused) audio.play().catch(function () {});
      updateKaraoke(true);
    });
    karaokeLinesEl.appendChild(button);
  });
  updateKaraoke(true);
}
function paintKaraokeLine(lineEl, line, time) {
  if (!lineEl || !line) return;
  (lineEl._wordEls || (lineEl._wordEls = Array.from(lineEl.querySelectorAll('.k-word')))).forEach(function (wordEl, wordIndex) {
    const word = line.words[wordIndex];
    if (!word) return;
    let fill = 0;
    const nextWord = line.words[wordIndex + 1];
    const maxDuration = Math.min(2.2, Math.max(0.55, 0.38 + word.text.length * 0.11));
    let effectiveEnd = Math.min(word.end, word.start + maxDuration);
    if (nextWord) effectiveEnd = Math.min(effectiveEnd, nextWord.start);
    if (time >= word.start && time >= effectiveEnd) fill = 100;
    else if (time > word.start) fill = Math.min(100, Math.max(0, (time - word.start) / Math.max(0.01, effectiveEnd - word.start) * 100));
    const fillText = fill.toFixed(1) + '%'; if (wordEl._syncFill !== fillText) { wordEl.style.setProperty('--fill', fillText); wordEl._syncFill = fillText; }
    const wordState = time < word.start ? 0 : (time >= effectiveEnd ? 2 : 1);
    if (wordEl._syncState !== wordState) {
      wordEl._syncState = wordState;
      wordEl.classList.toggle('word-past', wordState === 2);
      wordEl.classList.toggle('word-active', wordState === 1);
      wordEl.classList.toggle('word-future', wordState === 0);
    }
    if (appSettings.karaokeMode === 'typing') {
      Array.from(wordEl.querySelectorAll('.k-letter')).forEach(function (letterEl) {
        const start = Number(letterEl.dataset.start);
        const end = Number(letterEl.dataset.end);
        letterEl.classList.toggle('typed', time >= end);
        letterEl.classList.toggle('typing-current', time >= start && time < end);
      });
    }
  });
}
function updateKaraoke(force) {
  if (!karaokeLines.length) return;
  const time = lyricsSyncTime();
  let active = -1;
  let low = 0;
  let high = karaokeLines.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (time >= karaokeLines[middle].start) { active = middle; low = middle + 1; } else high = middle - 1;
  }
  const lastStarted = active;
  if (active >= 0 && time > karaokeLines[active].end + 0.8 && (active + 1 >= karaokeLines.length || karaokeLines[active + 1].start - time > 0.8)) active = -1;
  const changed = active !== karaokeIndex || lastStarted !== karaokeLastStarted;
  if (changed || force) {
    const previous = karaokeIndex;
    karaokeIndex = active;
    karaokeLastStarted = lastStarted;
    Array.from(karaokeLinesEl.children).forEach(function (lineEl, index) {
      lineEl.classList.toggle('active', index === active);
      lineEl.classList.toggle('past', index < (active >= 0 ? active : lastStarted + 1));
    });
    if (force || previous < 0 || Math.abs(active - previous) > 1) {
      Array.from(karaokeLinesEl.children).forEach(function (lineEl, index) { paintKaraokeLine(lineEl, karaokeLines[index], time); });
    } else {
      if (previous >= 0) paintKaraokeLine(karaokeLinesEl.children[previous], karaokeLines[previous], time);
      if (active >= 0) paintKaraokeLine(karaokeLinesEl.children[active], karaokeLines[active], time);
    }
    const scrollIndex = active >= 0 ? active : Math.min(lastStarted + 1, karaokeLinesEl.children.length - 1);
    const activeEl = karaokeLinesEl.children[Math.max(0, scrollIndex)];
    if (activeEl) activeEl.scrollIntoView({ block: 'center', behavior: 'auto' });
    const claudeBadge = document.getElementById('claudeTheme');
    if (claudeBadge) {
      const showClaude = appSettings.karaokeMode === 'claude' && active >= 0 && activeEl;
      claudeBadge.hidden = !showClaude;
      if (showClaude) {
        claudeBadge.textContent = 'Claude · ' + (activeEl.dataset.claudeLabel || 'ритм');
        const effectKey = active + ':' + (activeEl.dataset.claudeTheme || 'rise');
        if (claudeEffectKey !== effectKey) { claudeEffectKey = effectKey; spawnClaudeEffects(activeEl.dataset.claudeTheme || 'rise', activeEl); }
      } else { claudeEffectKey = ''; clearClaudeEffects(); }
    }
  } else if (active >= 0) {
    paintKaraokeLine(karaokeLinesEl.children[active], karaokeLines[active], time);
  }
}

/* claude detector start */
const CLAUDE_THEMES = [
  { key: 'love', label: 'любовь', words: ['любов', 'сердц', 'поцел', 'обним', 'рядом', 'малыш', 'девочк', 'красив', 'love', 'heart', 'kiss', 'baby', 'girl'] },
  { key: 'fire', label: 'огонь и энергия', words: ['огон', 'горит', 'горю', 'плам', 'жар', 'неон', 'танц', 'вечерин', 'бит', 'кач', 'вайб', 'fire', 'burn', 'dance', 'party', 'vibe', 'beat'] },
  { key: 'sad', label: 'грусть', words: ['груст', 'слез', 'боль', 'болит', 'один', 'одинок', 'холод', 'дожд', 'темно', 'пуст', 'прости', 'уход', 'ухож', 'sad', 'cry', 'alone', 'rain', 'hurt'] },
  { key: 'gold', label: 'деньги и статус', words: ['деньг', 'кэш', 'кеш', 'богат', 'корол', 'золот', 'цеп', 'бриллиант', 'money', 'cash', 'gold', 'boss', 'flex', 'rich'] },
  { key: 'speed', label: 'скорость и город', words: ['машин', 'дорог', 'скорост', 'город', 'улиц', 'гонк', 'мотор', 'drive', 'fast', 'street', 'city', 'road'] },
  { key: 'dream', label: 'мечты и небо', words: ['небо', 'небе', 'звезд', 'лун', 'меч', 'облак', 'космос', 'лететь', 'dream', 'sky', 'moon', 'star', 'fly'] },
  { key: 'blood', label: 'кровь', words: ['кров', 'рана', 'вен', 'пульс', 'сердцеби', 'bleed', 'blood', 'vein'] },
  { key: 'dark', label: 'тьма и злость', words: ['ненави', 'злост', 'враг', 'кров', 'смерт', 'демон', 'войн', 'hate', 'blood', 'dark', 'death', 'war'] },
  { key: 'nature', label: 'природа', words: ['лето', 'солнц', 'море', 'ветер', 'цвет', 'рассвет', 'закат', 'summer', 'sun', 'sea', 'wind'] }
];
function detectClaudeTheme(text) {
  const value = String(text || '').toLowerCase().replace(/ё/g, 'е');
  let best = null;
  CLAUDE_THEMES.forEach(function (theme) {
    let score = 0;
    theme.words.forEach(function (word) { if (value.indexOf(word) !== -1) score += word.length > 4 ? 3 : 2; });
    if (theme.key === 'fire' && value.indexOf('!') !== -1) score += 1;
    if (theme.key === 'dream' && value.indexOf('?') !== -1) score += 1;
    if (theme.key === 'sad' && value.indexOf('...') !== -1) score += 2;
    if (score && (!best || score > best.score)) best = { key: theme.key, label: theme.label, score: score };
  });
  if (best) return best;
  const fallbacks = [{ key: 'rise', label: 'подъём' }, { key: 'pop', label: 'акцент' }, { key: 'slide', label: 'движение' }, { key: 'wave', label: 'волна' }, { key: 'zoom', label: 'приближение' }];
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return fallbacks[hash % fallbacks.length];
}

let claudeEffectKey = '';
let claudeEffectTimer = null;
const CLAUDE_EFFECT_SYMBOLS = {
  love: ['♥', '♡', '♥', '❤'],
  fire: ['✦', '●', '✧', '🔥'],
  sad: ['', ''],
  blood: ['', ''],
  gold: ['✦', '●', '✧', '◆'],
  speed: ['', ''],
  dream: ['★', '✦', '☾', '✧'],
  dark: ['', ''],
  nature: ['❀', '✿', '❧', '✦'],
  fallback: ['♪', '✦', '♫', '●']
};
function clearClaudeEffects() {
  if (claudeEffectTimer) { clearTimeout(claudeEffectTimer); claudeEffectTimer = null; }
  const layer = document.getElementById('claudeEffects');
  if (layer) layer.innerHTML = '';
}
function spawnClaudeEffects(theme, activeEl) {
  const layer = document.getElementById('claudeEffects');
  if (!layer || !activeEl || !karaokeOverlay) return;
  if (claudeEffectTimer) { clearTimeout(claudeEffectTimer); claudeEffectTimer = null; }
  const themeKey = CLAUDE_EFFECT_SYMBOLS[theme] ? theme : 'fallback';
  const symbols = CLAUDE_EFFECT_SYMBOLS[themeKey];
  const overlayRect = karaokeOverlay.getBoundingClientRect();
  const rect = activeEl.getBoundingClientRect();
  layer.innerHTML = '';
  layer.className = 'claude-effects effects-' + themeKey;
  const counts = { love: 36, fire: 40, sad: 44, blood: 32, gold: 36, speed: 26, dream: 36, dark: 30, nature: 34, fallback: 28 };
  const count = counts[themeKey] || 30;
  for (let i = 0; i < count; i++) {
    const particle = document.createElement('span');
    particle.className = 'claude-particle effect-' + themeKey;
    particle.textContent = symbols[i % symbols.length];
    let x = rect.left - overlayRect.left + Math.random() * Math.max(80, rect.width);
    let y = rect.top - overlayRect.top + Math.random() * Math.max(40, rect.height);
    let dx = (Math.random() * 140 - 70).toFixed(0) + 'px';
    let dy = (-170 + Math.random() * 80).toFixed(0) + 'px';
    if (themeKey === 'sad') { y -= 90 + Math.random() * 90; dx = (-24 + Math.random() * 18).toFixed(0) + 'px'; dy = (190 + Math.random() * 120).toFixed(0) + 'px'; }
    if (themeKey === 'blood') { y = rect.top - overlayRect.top + rect.height * (0.2 + Math.random() * 0.8); dx = '0px'; dy = (95 + Math.random() * 110).toFixed(0) + 'px'; }
    if (themeKey === 'speed') { x -= 90 + Math.random() * 80; dx = (240 + Math.random() * 180).toFixed(0) + 'px'; dy = (-18 + Math.random() * 36).toFixed(0) + 'px'; }
    if (themeKey === 'nature') { dx = (-95 + Math.random() * 190).toFixed(0) + 'px'; dy = (125 + Math.random() * 115).toFixed(0) + 'px'; }
    if (themeKey === 'dark') { dx = (-75 + Math.random() * 150).toFixed(0) + 'px'; dy = (-55 + Math.random() * 125).toFixed(0) + 'px'; }
    if (themeKey === 'gold' || themeKey === 'dream') { dy = (-125 + Math.random() * 65).toFixed(0) + 'px'; }
    const duration = 2.4 + Math.random() * 1.9;
    const delay = Math.random() * 1.5;
    particle.style.left = x.toFixed(0) + 'px';
    particle.style.top = y.toFixed(0) + 'px';
    particle.style.setProperty('--dx', dx);
    particle.style.setProperty('--dy', dy);
    particle.style.setProperty('--scale', (0.65 + Math.random() * 1.05).toFixed(2));
    particle.style.setProperty('--rot', (-38 + Math.random() * 76).toFixed(0) + 'deg');
    particle.style.setProperty('--duration', duration.toFixed(2) + 's');
    particle.style.setProperty('--delay', delay.toFixed(2) + 's');
    layer.appendChild(particle);
    setTimeout(function () { particle.remove(); }, (duration + delay) * 1000 + 250);
  }
  claudeEffectTimer = setTimeout(function () {
    if (appSettings.karaokeMode !== 'claude' || karaokeOverlay.hidden) { claudeEffectKey = ''; clearClaudeEffects(); return; }
    if (activeEl.classList.contains('active')) spawnClaudeEffects(theme, activeEl);
  }, 3000);
}

/* claude detector end */

applyAppSettings();

/* wave visual start */
(function initWaveVisual() {
  const canvas = document.getElementById('waveCanvas');
  const art = document.getElementById('waveArt');
  const cover = document.getElementById('waveCover');
  if (!canvas || !art) return;
  const ctx = canvas.getContext('2d');
  const stars = [];
  for (let i = 0; i < 170; i++) stars.push({ x: Math.random(), y: Math.random(), r: 0.5 + Math.random() * 1.7, speed: 0.2 + Math.random() * 0.8, phase: Math.random() * Math.PI * 2, yellow: Math.random() < 0.28 });
  let width = 0;
  let height = 0;
  let level = 0.25;
  let bass = 0.25;
  let treble = 0.2;
  let lastCover = '';
  function resize() {
    const rect = art.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const nextWidth = Math.max(320, Math.round(rect.width));
    const nextHeight = Math.max(260, Math.round(rect.height));
    if (nextWidth !== width || nextHeight !== height) {
      width = nextWidth;
      height = nextHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
  }
  function readAudio(time) {
    let targetLevel = 0.24 + Math.sin(time * 0.0016) * 0.05;
    let targetBass = 0.24 + Math.max(0, Math.sin(time * 0.0042)) * 0.18;
    let targetTreble = 0.2 + Math.max(0, Math.sin(time * 0.006 + 1.4)) * 0.14;
    try {
      if (typeof playing !== 'undefined' && playing && typeof eqAnalyser !== 'undefined' && eqAnalyser && typeof eqFreqData !== 'undefined' && eqFreqData) {
        eqAnalyser.getByteFrequencyData(eqFreqData);
        function avg(from, to) {
          let sum = 0;
          const start = Math.max(0, Math.floor(eqFreqData.length * from));
          const end = Math.max(start + 1, Math.floor(eqFreqData.length * to));
          for (let i = start; i < end; i++) sum += eqFreqData[i];
          return sum / ((end - start) * 255);
        }
        targetBass = Math.min(1, avg(0.01, 0.12) * 1.55);
        targetLevel = Math.min(1, avg(0.03, 0.55) * 1.45);
        targetTreble = Math.min(1, avg(0.45, 0.9) * 1.7);
      } else if (typeof playing !== 'undefined' && playing) {
        targetLevel = 0.5 + Math.max(0, Math.sin(time * 0.005)) * 0.28;
        targetBass = 0.46 + Math.max(0, Math.sin(time * 0.007)) * 0.42;
        targetTreble = 0.36 + Math.max(0, Math.sin(time * 0.011 + 2)) * 0.3;
      }
    } catch (error) {}
    level += (targetLevel - level) * 0.08;
    bass += (targetBass - bass) * 0.12;
    treble += (targetTreble - treble) * 0.1;
  }
  function updateCover() {
    try {
      const track = (typeof queue !== 'undefined' && queue) ? queue[current] : null;
      const url = track && track.cover ? String(track.cover) : '';
      if (url !== lastCover) {
        lastCover = url;
        if (cover) {
          cover.style.backgroundImage = url ? 'url("' + url.replace(/"/g, '') + '")' : '';
          cover.textContent = url ? '' : 'Я';
        }
      }
    } catch (error) {}
    if (cover) cover.style.transform = 'translate(-50%,-50%) scale(' + (1 + bass * 0.025).toFixed(3) + ')';
  }
  function ringPoint(cx, cy, radius, angle, time) {
    const wave = Math.sin(angle * 3 + time * 0.0018) * 2.2 + Math.sin(angle * 7 - time * 0.0013) * 1.4 + Math.sin(angle * 13 + time * 0.0024) * 0.7 * (0.4 + treble);
    const r = radius + wave * (0.55 + level);
    return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
  }
  function drawArc(cx, cy, radius, start, end, time, lineWidth, alpha, color) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(255,214,10,0.95)';
    ctx.shadowBlur = lineWidth * 5;
    ctx.beginPath();
    const steps = Math.max(24, Math.floor(Math.abs(end - start) * 70));
    for (let i = 0; i <= steps; i++) {
      const angle = start + (end - start) * i / steps;
      const point = ringPoint(cx, cy, radius, angle, time);
      if (i === 0) ctx.moveTo(point[0], point[1]); else ctx.lineTo(point[0], point[1]);
    }
    ctx.stroke();
    ctx.restore();
  }
  function draw(time) {
    resize();
    readAudio(time);
    updateCover();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.min(width, height) * 0.43 * (1 + bass * 0.018);
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.55);
    glow.addColorStop(0, 'rgba(255,214,10,0.10)');
    glow.addColorStop(0.55, 'rgba(255,214,10,0.035)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    stars.forEach(function (star) {
      const x = ((star.x + time * 0.000002 * star.speed) % 1) * width;
      const y = (star.y + Math.sin(time * 0.0007 + star.phase) * 0.006) * height;
      ctx.globalAlpha = 0.18 + Math.abs(Math.sin(time * 0.0016 + star.phase)) * 0.72;
      ctx.fillStyle = star.yellow ? '#ffd60a' : '#ffffff';
      ctx.shadowColor = star.yellow ? 'rgba(255,214,10,0.95)' : 'rgba(255,255,255,0.9)';
      ctx.shadowBlur = 7;
      ctx.beginPath();
      ctx.arc(x, y, star.r * (1 + treble * 0.35), 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
    ctx.save();
    for (let i = 0; i < 220; i++) {
      const angle = i / 220 * Math.PI * 2 + time * 0.000015;
      const point = ringPoint(cx, cy, radius + (i % 9 === 0 ? 3 : 0), angle, time);
      ctx.globalAlpha = 0.12 + Math.abs(Math.sin(i * 12.9898 + time * 0.001)) * 0.5;
      ctx.fillStyle = i % 5 === 0 ? '#ffd60a' : '#ffffff';
      ctx.shadowColor = 'rgba(255,214,10,0.9)';
      ctx.shadowBlur = i % 17 === 0 ? 9 : 3;
      ctx.beginPath();
      ctx.arc(point[0], point[1], i % 17 === 0 ? 2.1 : 1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    drawArc(cx, cy, radius, 0, Math.PI * 2, time, 1.2, 0.16, '#ffd60a');
    const rotation = time * 0.00008;
    const mainStart = rotation + 0.65;
    const mainEnd = mainStart + Math.PI * 1.72;
    drawArc(cx, cy, radius, mainStart, mainEnd, time, 11, 0.07, '#ffd60a');
    drawArc(cx, cy, radius, mainStart, mainEnd, time, 6, 0.16, '#ffd60a');
    drawArc(cx, cy, radius, mainStart, mainEnd, time, 3, 0.95, '#ffd60a');
    drawArc(cx, cy, radius, mainStart, mainEnd, time, 1.4, 1, '#fff3b0');
    drawArc(cx, cy, radius, rotation + Math.PI * 1.78, rotation + Math.PI * 1.78 + 0.62, time, 2, 0.5, '#ffd60a');
    drawArc(cx, cy, radius, rotation + Math.PI * 0.15, rotation + Math.PI * 0.15 + 0.35, time, 1.6, 0.35, '#ffffff');
    ctx.save();
    for (let k = 0; k < 6; k++) {
      const angle = rotation + k * 1.13 + Math.sin(time * 0.001 + k) * 0.08;
      const point = ringPoint(cx, cy, radius, angle, time);
      ctx.globalAlpha = 0.55 + Math.abs(Math.sin(time * 0.002 + k * 1.7)) * 0.45;
      ctx.fillStyle = '#fff7cc';
      ctx.shadowColor = 'rgba(255,214,10,1)';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.arc(point[0], point[1], 2.6 + bass * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    const vignette = ctx.createRadialGradient(cx, cy, radius * 0.7, cx, cy, Math.max(width, height) * 0.72);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, 'rgba(0,0,0,0.72)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
    requestAnimationFrame(draw);
  }
  art.addEventListener('click', function () { if (typeof loadWave === 'function') loadWave(); });
  art.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (typeof loadWave === 'function') loadWave(); }
  });
  requestAnimationFrame(draw);
})();
/* wave visual end */

/* window controls init */
(function initWindowControls() {
  const bar = document.getElementById('windowTitlebar');
  if (!bar || !window.desktopAPI || !window.desktopAPI.windowControl) return;
  bar.querySelectorAll('[data-window-action]').forEach(function (button) {
    button.addEventListener('click', function () { window.desktopAPI.windowControl(button.dataset.windowAction); });
  });
  bar.addEventListener('dblclick', function (event) {
    if (!event.target.closest('.window-controls')) window.desktopAPI.windowControl('toggle-maximize');
  });
  if (window.desktopAPI.onWindowState) {
    window.desktopAPI.onWindowState(function (state) {
      document.body.classList.toggle('window-maximized', Boolean(state && state.maximized));
    });
  }
})();

/* played history for wave */
audio.addEventListener('playing', function () {
  try { if (queue[current] && loadedAudioTrackId === String(queue[current].id)) { consecutiveLoadFailures = 0; rememberPlayedTrack(queue[current]); } } catch (error) {}
});

/* whisper settings init */
(function initWhisperSettings() {
  const selfToggle = document.getElementById('whisperSelfToggle');
  const allToggle = document.getElementById('whisperAllToggle');
  if (selfToggle) selfToggle.addEventListener('change', function () {
    appSettings.whisperSelf = Boolean(selfToggle.checked);
    applyAppSettings();
    if (appSettings.whisperSelf) maybeAnalyzeCurrentTrack().catch(function () {});
  });
  if (allToggle) allToggle.addEventListener('change', function () {
    appSettings.whisperAll = Boolean(allToggle.checked);
    applyAppSettings();
    if (appSettings.whisperSelf && appSettings.whisperAll) maybeAnalyzeCurrentTrack().catch(function () {});
  });
})();

/* apple-island-js */
(function () {
  const island = document.querySelector('.player');
  if (!island) return;
  function isApple() { return document.body.dataset.theme === 'apple'; }
  function setExpanded(expanded) {
    island.classList.toggle('island-expanded', Boolean(expanded) && isApple());
    island.setAttribute('aria-expanded', island.classList.contains('island-expanded') ? 'true' : 'false');
  }
  island.setAttribute('aria-expanded', 'false');
  island.addEventListener('click', function (event) {
    if (!isApple()) return;
    if (event.target.closest('button, input, a, label, select')) return;
    setExpanded(!island.classList.contains('island-expanded'));
  });
  document.addEventListener('click', function (event) {
    if (isApple() && island.classList.contains('island-expanded') && !island.contains(event.target)) setExpanded(false);
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') setExpanded(false);
  });
  new MutationObserver(function () { if (!isApple()) setExpanded(false); }).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
})();

/* apple-dock-js */
(function () {
  const rail = document.querySelector('.rail');
  if (!rail) return;
  const items = Array.from(rail.querySelectorAll('.nav, .rail-button'));
  function isApple() { return document.body.dataset.theme === 'apple'; }
  function reset() {
    items.forEach(function (item) {
      const icon = item.querySelector('span');
      const label = item.querySelector('small');
      if (icon) icon.style.transform = '';
      if (label) label.style.transform = '';
      item.style.zIndex = '';
    });
  }
  rail.addEventListener('pointermove', function (event) {
    if (!isApple()) { reset(); return; }
    items.forEach(function (item) {
      const rect = item.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const distance = Math.abs(event.clientX - center);
      const influence = Math.max(0, 1 - distance / 155);
      const eased = influence * influence * (3 - 2 * influence);
      const icon = item.querySelector('span');
      const label = item.querySelector('small');
      if (icon) icon.style.transform = 'translateY(' + (-17 * eased).toFixed(1) + 'px) scale(' + (1 + 0.58 * eased).toFixed(3) + ')';
      if (label) label.style.transform = 'translateY(' + (3 * eased).toFixed(1) + 'px) scale(' + (1 + 0.13 * eased).toFixed(3) + ')';
      item.style.zIndex = String(10 + Math.round(eased * 20));
    });
  });
  rail.addEventListener('pointerleave', reset);
  new MutationObserver(function () { if (!isApple()) reset(); }).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
})();

/* separate-wave-window-js */
(function () {
  const waveWindow = document.getElementById('waveWindow');
  const canvas = document.getElementById('waveWindowCanvas');
  const playButton = document.getElementById('waveWindowPlay');
  const playIcon = document.getElementById('waveWindowPlayIcon');
  const closeButton = document.getElementById('waveWindowClose');
  const title = document.getElementById('waveWindowTitle');
  const artist = document.getElementById('waveWindowArtist');
  const status = document.getElementById('waveWindowStatus');
  const cover = document.getElementById('waveWindowCover');
  if (!waveWindow || !canvas || !playButton || !playIcon) return;
  const ctx = canvas.getContext('2d');
  const playSvg = "<svg viewBox='0 0 24 24' aria-hidden='true'><path d='M8 5v14l11-7z'/></svg>";
  const pauseSvg = "<svg viewBox='0 0 24 24' aria-hidden='true'><path d='M7 5h3.6v14H7zM13.4 5H17v14h-3.6z'/></svg>";
  let phase = 0;
  let frame = 0;
  let width = 0;
  let height = 0;
  function resize() {
    const rect = waveWindow.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    width = Math.max(320, Math.round(rect.width));
    height = Math.max(260, Math.round(rect.height));
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  function draw() {
    if (waveWindow.hidden || !waveWindow.offsetParent) { frame = requestAnimationFrame(draw); return; }
    const rect = waveWindow.getBoundingClientRect();
    if (Math.abs(rect.width - width) > 2 || Math.abs(rect.height - height) > 2) resize();
    phase += playing ? 0.016 : 0.005;
    ctx.clearRect(0, 0, width, height);
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, '#070707');
    gradient.addColorStop(0.52, '#030303');
    gradient.addColorStop(1, '#0a0908');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    const energy = playing ? 1 : 0.58;
    for (let i = 0; i < 26; i++) {
      const baseX = (i / 25) * width * 1.18 - width * 0.09;
      const amplitude = (16 + (i % 5) * 7) * energy;
      ctx.beginPath();
      for (let y = -50; y <= height + 50; y += 16) {
        const x = baseX + Math.sin(y * 0.008 + phase + i * 0.54) * amplitude + Math.sin(y * 0.0022 - phase * 0.72 + i * 0.31) * amplitude * 0.48;
        if (y === -50) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = i % 5 === 0 ? 'rgba(255,255,255,.52)' : 'rgba(255,255,255,.20)';
      ctx.lineWidth = i % 5 === 0 ? 1.7 : 1.15;
      ctx.stroke();
    }
    for (let i = 0; i < 9; i++) {
      const y = height * (0.12 + i * 0.11);
      ctx.beginPath();
      for (let x = -40; x <= width + 40; x += 22) {
        const yy = y + Math.sin(x * 0.006 + phase * 0.8 + i) * 13 * energy;
        if (x === -40) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.strokeStyle = 'rgba(255,255,255,.075)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    frame = requestAnimationFrame(draw);
  }
  function sync() {
    const track = waveActive && queue.length ? queue[current] : null;
    title.textContent = track ? track.title : 'Вайб-океан';
    if (cover) paintCover(cover, track || { title: 'Вайб-океан' });
    artist.textContent = track ? track.artist : 'Яндекс Музыка и SoundCloud под ваше настроение';
    status.textContent = trackLoading ? 'Собираю Вайб-океан…' : track && playing ? 'Вайб-океан играет' : track ? 'Вайб-океан на паузе' : 'Вайбик предлагает включить океан';
    const state = trackLoading ? 'loading' : playing && track ? 'pause' : 'play';
    if (playButton.dataset.state !== state) {
      playButton.dataset.state = state;
      playIcon.innerHTML = state === 'pause' ? pauseSvg : playSvg;
      playButton.setAttribute('aria-label', state === 'pause' ? 'Поставить Вайб-океан на паузу' : 'Запустить Вайб-океан');
    }
    playButton.classList.toggle('is-loading', Boolean(trackLoading));
  }
  function openWaveWindow() {
    showView('home');
    waveWindow.hidden = false;
    waveWindow.classList.add('is-open');
    resize();
    sync();
    cancelAnimationFrame(frame);
    draw();
  }
  function closeWaveWindow() {
    waveWindow.classList.add('is-open');
    sync();
  }
  window.openWaveWindow = openWaveWindow;
  window.closeWaveWindow = closeWaveWindow;
  playButton.addEventListener('click', function () {
    if (authRequired) return openModal();
    if (waveActive && queue.length) playBtn.click();
    else loadWave();
    setTimeout(sync, 80);
  });
  if (closeButton) closeButton.addEventListener('click', closeWaveWindow);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !waveWindow.hidden) closeWaveWindow();
  });
  document.addEventListener('click', function (event) {
    const menuButton = event.target.closest('.track-wave-menu-btn');
    if (menuButton) { if (isReal()) openWaveWindow(); return; }
    const waveButton = event.target.closest('.wave-play');
    const waveArt = event.target.closest('#waveArt');
    if (waveButton || waveArt) {
      if (!isReal()) return;
      openWaveWindow();
      if (waveButton && waveButton.classList.contains('nav') && waveActive && queue.length) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const sectionButton = event.target.closest('.nav, .rail-button');
    if (sectionButton && !waveWindow.hidden) closeWaveWindow();
  }, true);
  window.addEventListener('resize', function () { if (!waveWindow.hidden) resize(); });
  setInterval(function () { if (!waveWindow.hidden) sync(); }, 300);
  /* embedded-wave-start */
  waveWindow.hidden = false;
  waveWindow.classList.add('is-open');
  resize();
  sync();
  draw();
})();

/* claude-semantic-word-effects */
(function () {
  var CATEGORIES = [
    ['chain', ['цеп', 'chain', 'оков', 'кандал']],
    ['crown', ['корон', 'корол', 'king', 'queen', 'трон']],
    ['lightning', ['молни', 'гром', 'lightning', 'thunder', 'электрич']],
    ['death', ['умер', 'умира', 'смерт', 'мертв', 'покойн', 'погиб', 'убит', 'убил', 'убива', 'убийств', 'казнь', 'казни', 'казнил', 'казнен', 'труп', 'гроб', 'могил', 'кладбищ', 'похорон', 'траур', 'некролог', 'dead', 'death', 'died', 'dying', 'kill', 'killed', 'murder', 'grave', 'funeral', 'corpse', 'coffin', 'tomb', 'deceased']],
    ['injury', ['увеч', 'травм', 'перелом', 'ранен', 'ранени', 'искалеч', 'инвалид', 'ожог', 'обожг', 'синяк', 'ушиб', 'порез', 'порезан', 'кровотеч', 'кровоподтек', 'сотрясени', 'контузи', 'ампутац', 'протез', 'костыл', 'гипс', 'бинт', 'повязк', 'шрам', 'injury', 'injured', 'wound', 'wounded', 'fracture', 'bruise', 'scar', 'mutilat']],
    ['blood', ['кров', 'blood', 'bleed', 'рана']],
    ['money', ['деньг', 'денеж', 'монет', 'купюр', 'банкнот', 'кэш', 'кеш', 'cash', 'money', 'бабк', 'руб', 'доллар', 'евро', 'богат', 'миллион']],
    ['diamond', ['бриллиант', 'алмаз', 'diamond', 'золот', 'gold', 'серебр', 'жемчуг']],
    ['fire', ['огн', 'горит', 'горю', 'горящ', 'плам', 'жар', 'fire', 'burn', 'flame']],
    ['heart', ['любов', 'люблю', 'сердц', 'обним', 'love', 'heart', 'малыш']],
    ['snow', ['снег', 'мороз', 'холод', 'snow', 'frozen', 'зима', 'льд']],
    ['rain', ['дожд', 'слез', 'плач', 'rain', 'cry', 'tear']],
    ['star', ['звезд', 'небо', 'star', 'мечта']],
    ['wings', ['крыль', 'крыл', 'лететь', 'лета', 'полет', 'fly', 'wing', 'птиц']],
    ['speed', ['быстр', 'скорост', 'гонк', 'drive', 'fast', 'ветер']],
    ['smoke', ['дым', 'smoke', 'туман', 'сигарет']],
    ['flower', ['цвет', 'flower', 'rose', 'лепест', 'роза']],
    ['sea', ['море', 'морск', 'волн', 'океан', 'sea', 'ocean', 'wave', 'берег']],
    ['sun', ['солнц', 'рассвет', 'закат', 'sun', 'сия']],
    ['angel', ['ангел', 'angel']],
    ['dark', ['демон', 'дьявол', 'hell', 'devil', 'тьм', 'темнот', 'смерт', 'death']],
    ['bubble', ['вино', 'шампан', 'wine', 'champagne']],
    ['music', ['музык', 'песн', 'music', 'song', 'мелод', 'ритм']],
    ['neon', ['неон', 'вывеск', 'фонарь', 'прожектор', 'neon']],
    ['eye', ['глаз', 'взгляд', 'eye', 'смотр']],
    ['chain', ['прикован', 'закован', 'наручник', 'плен', 'невол', 'клетк', 'тюрьм', 'решетк', 'заключен', 'арест', 'рабств', 'prison', 'cage', 'locked']],
    ['money', ['зарплат', 'гонорар', 'банк', 'наличн', 'монетк', 'копейк', 'цент', 'фунт', 'йен', 'биткоин', 'крипт', 'капитал', 'доход', 'цена', 'цены', 'магазин', 'купить', 'купил', 'покуп', 'прода', 'salary', 'bank', 'price', 'shop', 'buy', 'sell']],
    ['rain', ['ливень', 'мокр', 'капл', 'лужа', 'груст', 'печал', 'тоск', 'sad', 'lonely tears', 'wet']],
    ['wings', ['улета', 'взлет', 'взмы', 'порх', 'перыш', 'перья', 'голубь', 'голуби', 'ворон', 'сокол', 'орел', 'лебед', 'журавл', 'чайк', 'ласточк', 'свобод', 'вольн', 'отпуст', 'вырвал', 'поднима', 'вверх', 'bird', 'freedom', 'rise', 'feather']],
    ['heart', ['мама', 'папа', 'семь', 'друг', 'подруг', 'вместе', 'рядом', 'родн', 'прости', 'прощени', 'любим', 'милый', 'дорогой', 'family', 'friend', 'together', 'forgive', 'darling']],
    ['fire', ['злост', 'гнев', 'ярост', 'дракон', 'пепел', 'уголь', 'искр', 'сгор', 'вспых', 'anger', 'dragon', 'ash', 'ember']],
    ['snow', ['метел', 'вьюг', 'иней', 'сугроб', 'снеговик', 'рождеств', 'новогодн', 'елка', 'winter', 'christmas', 'frost']],
    ['sea', ['глубок', 'плыв', 'прибой', 'шторм', 'пляж', 'вода', 'воды', 'воду', 'водой', 'река', 'реки', 'озеро', 'озера', 'пруд', 'ручей', 'водопад', 'купа', 'тону', 'deep', 'swim', 'river', 'lake', 'beach', 'water']],
    ['sun', ['день', 'утро', 'вечером', 'вечера', 'сегодня', 'лето', 'летом', 'июн', 'июл', 'август', 'молод', 'юност', 'жизн', 'просн', 'day', 'morning', 'summer', 'young', 'life', 'wake']],
    ['star', ['созвезд', 'комет', 'метеор', 'constellation', 'comet', 'meteor']],
    ['speed', ['мотор', 'турбо', 'бежать', 'бегу', 'бежит', 'бегут', 'мчит', 'несется', 'run', 'running', 'turbo', 'engine']],
    ['smoke', ['кальян', 'смог', 'испарени', 'дымок', 'fog', 'mist', 'vapor']],
    ['flower', ['букет', 'ромашк', 'тюльпан', 'лили', 'орхиде', 'весн', 'апрел', 'саду', 'сада', 'садом', 'цветник', 'spring', 'garden', 'bouquet']],
    ['diamond', ['рубин', 'изумруд', 'сапфир', 'кристалл', 'красот', 'красив', 'прекрасн', 'beauty', 'beautiful', 'ruby', 'emerald', 'crystal']],
    ['blood', ['больно', 'болит', 'страда', 'мучен', 'шрам', 'агони', 'вены', 'вену', 'pain', 'suffer', 'scar']],
    ['dark', ['мрак', 'бездн', 'пропаст', 'грех', 'могил', 'похорон', 'умира', 'злодей', 'чудовищ', 'ада', 'аду', 'адск', 'grave', 'villain', 'sin', 'abyss']],
    ['angel', ['надежд', 'вера', 'веры', 'вере', 'верой', 'верю', 'молитв', 'душа', 'души', 'душу', 'райск', 'рая', 'раю', 'свят', 'благослов', 'hope', 'faith', 'soul', 'pray', 'heaven']],
    ['music', ['гитар', 'пианин', 'барабан', 'скрипк', 'микрофон', 'сцен', 'концерт', 'петь', 'поет', 'певец', 'певица', 'диджей', 'рэп', 'рок', 'джаз', 'блюз', 'клавиш', 'струн', 'ноты', 'нота', 'аккорд', 'guitar', 'piano', 'drums', 'sing', 'concert', 'stage']],
    ['neon', ['светодиод', 'гирлянд', 'sign', 'lights']],
    ['eye', ['ресниц', 'зрачок', 'видеть', 'вижу', 'видит', 'look', 'see', 'eyes']],
    ['crown', ['принц', 'принцес', 'император', 'царь', 'цариц', 'престол', 'prince', 'princess', 'emperor', 'throne']],
    ['lightning', ['гроза', 'разряд', 'электро', 'сила', 'мощь', 'энерги', 'power', 'energy', 'storm']],
    ['bubble', ['коктейл', 'виски', 'водка', 'пиво', 'алкогол', 'пьяный', 'пьяна', 'бармен', 'бутылк', 'бокал', 'cocktail', 'whiskey', 'vodka', 'beer', 'bottle']],
    ['moon', ['луна', 'луны', 'луну', 'луной', 'ночь', 'ночи', 'ночью', 'полноч', 'сна', 'сне', 'сну', 'сном', 'сплю', 'спит', 'спать', 'заснул', 'сновид', 'одинок', 'одиночеств', 'пустот', 'moon', 'night', 'sleep', 'dream', 'alone', 'lonely']],
    ['cloud', ['облак', 'туч', 'пасмурн', 'cloud', 'sky']],
    ['wind', ['воздух', 'бриз', 'сквозняк', 'дует', 'порыв', 'дыхани', 'вдох', 'выдох', 'wind', 'air', 'breath', 'breeze']],
    ['earth', ['земля', 'земли', 'землю', 'землей', 'мира', 'мире', 'миру', 'миром', 'глобус', 'континент', 'earth', 'world', 'globe']],
    ['planet', ['планет', 'галактик', 'вселенн', 'орбит', 'космос', 'марс', 'венера', 'сатурн', 'юпитер', 'planet', 'galaxy', 'universe', 'space']],
    ['rocket', ['ракет', 'запуск', 'космонавт', 'астронавт', 'будущ', 'rocket', 'launch', 'future']],
    ['alien', ['инопланет', 'нло', 'пришелец', 'марсианин', 'ufo', 'alien']],
    ['mountain', ['горы', 'гору', 'горой', 'вершин', 'скал', 'пик', 'высоко', 'альп', 'эверест', 'mountain', 'peak', 'cliff', 'high']],
    ['forest', ['леса', 'лесу', 'лесом', 'дерев', 'сосн', 'ель', 'дуб', 'берез', 'роща', 'forest', 'tree', 'woods']],
    ['desert', ['пустын', 'песок', 'песка', 'дюн', 'оазис', 'саванн', 'desert', 'sand', 'dune']],
    ['island', ['остров', 'пальм', 'тропик', 'гавай', 'island', 'palm', 'tropical']],
    ['city', ['город', 'улиц', 'мегаполис', 'район', 'проспект', 'бульвар', 'city', 'street', 'town']],
    ['home', ['домой', 'дома', 'дому', 'доме', 'домашн', 'квартир', 'комнат', 'крыша', 'деревн', 'село', 'изба', 'home', 'house', 'room', 'roof', 'village']],
    ['door', ['дверь', 'двери', 'вход', 'выход', 'порог', 'прощани', 'прощай', 'ухожу', 'уходи', 'последний', 'конец', 'финал', 'door', 'goodbye', 'exit', 'last', 'end']],
    ['window', ['окно', 'окна', 'окну', 'витрин', 'подоконник', 'window']],
    ['bridge', ['мост', 'моста', 'переправ', 'bridge']],
    ['stairs', ['лестниц', 'ступен', 'этаж', 'stairs', 'steps', 'ladder']],
    ['train', ['поезд', 'вокзал', 'метро', 'рельс', 'станци', 'train', 'station', 'metro']],
    ['road', ['дорог', 'путь', 'пути', 'трасса', 'шоссе', 'путешеств', 'далеко', 'идти', 'шага', 'шаг', 'road', 'path', 'journey', 'far', 'walk']],
    ['car', ['машин', 'автомобил', 'такси', 'руль', 'колес', 'car', 'taxi', 'wheel', 'drive']],
    ['ship', ['корабл', 'лодк', 'парус', 'капитан', 'якорь', 'ship', 'boat', 'sail', 'captain']],
    ['plane', ['самолет', 'авиа', 'пилот', 'аэропорт', 'рейс', 'plane', 'airport', 'pilot', 'flight']],
    ['phone', ['телефон', 'звонок', 'звонит', 'смартфон', 'сообщени', 'phone', 'call', 'smartphone']],
    ['computer', ['компьютер', 'экран', 'интернет', 'код', 'программ', 'computer', 'screen', 'internet', 'code']],
    ['film', ['кино', 'фильм', 'сериал', 'камер', 'съемк', 'кадр', 'movie', 'film', 'cinema', 'camera']],
    ['game', ['игра', 'игры', 'играть', 'геймер', 'уровень', 'джойстик', 'game', 'play', 'level']],
    ['school', ['школ', 'урок', 'учител', 'ученик', 'класс', 'экзамен', 'school', 'lesson', 'teacher', 'student']],
    ['work', ['работ', 'офис', 'начальник', 'дело', 'бизнес', 'карьер', 'work', 'office', 'business', 'job']],
    ['book', ['книг', 'рассказ', 'истори', 'сказк', 'роман', 'страниц', 'читать', 'легенд', 'миф', 'book', 'story', 'read', 'novel']],
    ['art', ['художник', 'картин', 'рисова', 'краски', 'палитр', 'art', 'paint', 'draw', 'artist']],
    ['photo', ['фото', 'снимок', 'памят', 'прошлое', 'вспомина', 'забыл', 'забыть', 'photo', 'memory', 'past', 'remember', 'forget']],
    ['letter', ['письм', 'конверт', 'записк', 'имя', 'имени', 'зовут', 'называ', 'писать', 'letter', 'mail', 'name', 'write']],
    ['mirror', ['зеркал', 'отражени', 'осколк', 'стекл', 'разбил', 'mirror', 'glass', 'reflection', 'broken']],
    ['key', ['ключ', 'секрет', 'тайна', 'тайны', 'замок', 'замка', 'скрыт', 'key', 'secret', 'lock', 'hidden']],
    ['infinity', ['бесконечн', 'вечност', 'навсегда', 'вечный', 'судьба', 'предназнач', 'карма', 'infinity', 'forever', 'eternal', 'fate', 'destiny']],
    ['clock', ['время', 'времен', 'часы', 'часов', 'минут', 'секунд', 'ждать', 'жду', 'старый', 'старая', 'срок', 'момент', 'вчера', 'завтра', 'time', 'clock', 'wait', 'minute', 'second', 'old']],
    ['magic', ['маги', 'волшеб', 'заклинани', 'чудо', 'фокус', 'ведьм', 'фея', 'эльф', 'magic', 'spell', 'miracle', 'wizard', 'fairy']],
    ['luck', ['удач', 'фортун', 'клевер', 'везет', 'luck', 'fortune', 'clover']],
    ['dice', ['кубик', 'казино', 'ставка', 'рулетк', 'dice', 'casino', 'bet']],
    ['cards', ['карты', 'карта', 'покер', 'туз', 'колод', 'джокер', 'cards', 'poker', 'ace', 'joker']],
    ['trophy', ['побед', 'чемпион', 'кубок', 'приз', 'выиграл', 'первый', 'первая', 'trophy', 'winner', 'champion', 'prize', 'first']],
    ['ball', ['мяч', 'футбол', 'гол', 'баскетбол', 'спорт', 'прыжок', 'прыга', 'ball', 'football', 'goal', 'sport', 'jump']],
    ['dance', ['танец', 'танц', 'дискотек', 'клуб', 'dance', 'dancing', 'club', 'disco']],
    ['party', ['вечеринк', 'праздник', 'тусовк', 'конфетти', 'шарики', 'салют', 'party', 'celebrate', 'confetti', 'balloon']],
    ['birthday', ['торт', 'свечи', 'свеча', 'юбилей', 'именин', 'пирожн', 'десерт', 'рождени', 'birthday', 'cake', 'candle']],
    ['coffee', ['кофе', 'капучино', 'эспрессо', 'латте', 'чай', 'coffee', 'tea', 'cup']],
    ['candy', ['конфет', 'сладк', 'сахар', 'шоколад', 'леденец', 'карамель', 'candy', 'sweet', 'sugar', 'chocolate']],
    ['perfume', ['духи', 'аромат', 'запах', 'парфюм', 'пахнет', 'perfume', 'scent', 'smell']],
    ['fashion', ['мода', 'моды', 'стиль', 'одежд', 'платье', 'туфли', 'кроссовк', 'очки', 'сумка', 'джинсы', 'куртка', 'fashion', 'style', 'dress', 'shoes', 'glasses']],
    ['hat', ['шляп', 'кепк', 'шапк', 'hat', 'cap']],
    ['ring', ['кольц', 'обручальн', 'серьги', 'браслет', 'кулон', 'ring', 'jewelry', 'bracelet']],
    ['umbrella', ['зонт', 'зонтик', 'umbrella']],
    ['kiss', ['поцел', 'губы', 'губ', 'целова', 'kiss', 'lips']],
    ['smile', ['улыб', 'смех', 'смеет', 'радост', 'счастлив', 'весел', 'привет', 'smile', 'laugh', 'happy', 'joy', 'hello']],
    ['fear', ['страх', 'страшно', 'ужас', 'кошмар', 'боюсь', 'боится', 'паник', 'fear', 'scared', 'horror', 'nightmare']],
    ['shadow', ['тень', 'тени', 'силуэт', 'пустой', 'пустая', 'ничто', 'потерял', 'проиграл', 'shadow', 'empty', 'lost', 'lose']],
    ['light', ['свет', 'света', 'ламп', 'луч', 'лучи', 'яркий', 'яркая', 'light', 'lamp', 'bright', 'beam']],
    ['voice', ['голос', 'эхо', 'крик', 'кричит', 'шепот', 'звук', 'говорить', 'сказать', 'речь', 'слушать', 'слышать', 'voice', 'echo', 'scream', 'whisper', 'sound', 'speak']],
    ['silence', ['тишин', 'молчани', 'безмолви', 'тихо', 'никогда', 'стоп', 'хватит', 'останови', 'silence', 'quiet', 'never', 'stop']],
    ['heartbeat', ['пульс', 'стук', 'биени', 'heartbeat', 'pulse']],
    ['hand', ['руки', 'рука', 'руку', 'ладон', 'пальц', 'прикоснов', 'держи', 'держит', 'hand', 'touch', 'hold', 'fingers']],
    ['mask', ['маск', 'лицемер', 'ложь', 'лжешь', 'обман', 'неправд', 'mask', 'lie', 'fake']],
    ['ghost', ['призрак', 'привидени', 'фантом', 'ghost', 'phantom', 'spirit']],
    ['butterfly', ['бабочк', 'мотылек', 'butterfly']],
    ['cat', ['кошка', 'кошки', 'котик', 'котенок', 'коты', 'кота', 'коту', 'cat', 'kitten']],
    ['dog', ['собак', 'щенок', 'щенка', 'пса', 'псу', 'псом', 'dog', 'puppy']],
    ['wolf', ['волк', 'вой', 'воет', 'стая', 'wolf']],
    ['snake', ['змея', 'змеи', 'змей', 'кобр', 'snake']],
    ['fish', ['рыб', 'акул', 'кит', 'дельфин', 'русалк', 'fish', 'shark', 'whale', 'dolphin']],
    ['horse', ['лошад', 'скакун', 'жереб', 'грива', 'копыт', 'horse']],
    ['bear', ['медвед', 'мишка', 'bear']],
    ['fox', ['лиса', 'лисы', 'лису', 'лисиц', 'fox']],
    ['rabbit', ['заяц', 'зайка', 'кролик', 'rabbit', 'bunny']],
    ['spider', ['паук', 'паутин', 'spider', 'web']],
    ['bee', ['пчел', 'оса', 'осы', 'мед', 'улей', 'bee', 'honey']],
    ['knife', ['нож', 'ножа', 'кинжал', 'лезви', 'резать', 'knife', 'blade']],
    ['bullet', ['пуля', 'пули', 'пистолет', 'выстрел', 'ствол', 'курок', 'bullet', 'gun', 'shot']],
    ['sword', ['меч', 'меча', 'сабл', 'клинок', 'битва', 'враг', 'противник', 'соперник', 'sword', 'battle', 'enemy']],
    ['shield', ['щит', 'щита', 'защит', 'герой', 'героя', 'супергерой', 'shield', 'hero', 'protect']],
    ['bomb', ['бомб', 'взрыв', 'гранат', 'война', 'войны', 'фронт', 'солдат', 'bomb', 'explosion', 'war', 'soldier']],
    ['ice', ['лед', 'льда', 'ледян', 'замерз', 'сосульк', 'айсберг', 'ice', 'frozen', 'freeze']],
    ['poison', ['яд', 'яда', 'отрав', 'токсин', 'зелье', 'poison', 'toxic']],
    ['medicine', ['врач', 'доктор', 'лекарств', 'таблетк', 'больниц', 'лечить', 'исцелени', 'doctor', 'medicine', 'pill', 'heal']],
    ['stone', ['камень', 'камня', 'бетон', 'кирпич', 'стена', 'стены', 'stone', 'rock', 'wall', 'concrete']],
    ['autumn', ['осень', 'осени', 'листопад', 'сентябр', 'октябр', 'ноябр', 'падать', 'падение', 'вниз', 'autumn', 'fall', 'leaves']],
    ['pumpkin', ['тыкв', 'хэллоуин', 'pumpkin', 'halloween']],
    ['red', ['красн', 'алый', 'багров', 'red']],
    ['blue', ['синий', 'синяя', 'голубой', 'голубая', 'лазурн', 'бирюзов', 'blue']],
    ['green', ['зелен', 'green']],
    ['pink', ['розов', 'pink']],
    ['purple', ['фиолет', 'сиренев', 'лилов', 'пурпур', 'purple', 'violet']],
    ['yellow', ['желт', 'лимонн', 'yellow']],
    ['orange', ['оранжев', 'рыжий', 'рыжая', 'orange']],
    ['black', ['черн', 'black']],
    ['white', ['белый', 'белая', 'белое', 'белоснежн', 'white']],
    ['gray', ['серый', 'серая', 'стальной', 'gray', 'grey']],
    ['brown', ['коричнев', 'шоколадн', 'карий', 'карие', 'brown']]
  ]; /* claude-expanded-categories */
  var BURSTS = {
    diamond: { symbols: ['◆', '✦', '✧'], count: 16, dy: [-115, -50] },
    heart: { symbols: ['♥', '♡', '❤'], count: 16, dy: [-125, -60] },
    snow: { symbols: ['❄', '✻', '•'], count: 20, dy: [65, 125] },
    star: { symbols: ['★', '✦', '☾', '✧'], count: 18, dy: [-120, -55] },
    flower: { symbols: ['❀', '✿', '❧'], count: 16, dy: [45, 105] },
    dark: { symbols: ['▲', '◆', '✦'], count: 16, dy: [-95, 55] },
    bubble: { symbols: ['○', '◯', '●'], count: 18, dy: [-130, -65] },
    music: { symbols: ['♪', '♫', '✦'], count: 16, dy: [-120, -55] },
    neon: { symbols: ['✦', '●', '✧'], count: 18, dy: [-105, -45] },
    eye: { symbols: ['✦', '◎', '✧'], count: 12, dy: [-90, -40] }
  };

  var COLORS = {
    death: 'rgba(148,163,184,.92)', injury: 'rgba(255,69,58,.92)',
    chain: 'rgba(203,213,225,.72)', money: 'rgba(255,214,10,.82)', rain: 'rgba(100,210,255,.82)', wings: 'rgba(191,219,254,.82)', heart: 'rgba(255,90,165,.85)', fire: 'rgba(255,110,0,.9)', snow: 'rgba(186,230,253,.9)', sea: 'rgba(56,189,248,.85)', sun: 'rgba(255,214,10,.9)', star: 'rgba(196,181,253,.9)', speed: 'rgba(125,211,252,.85)', smoke: 'rgba(203,213,225,.65)', flower: 'rgba(110,231,183,.85)', diamond: 'rgba(125,211,252,.9)', blood: 'rgba(255,51,72,.9)', dark: 'rgba(148,163,184,.72)', angel: 'rgba(255,224,102,.9)', music: 'rgba(196,181,253,.9)', neon: 'rgba(34,211,238,.9)', eye: 'rgba(125,211,252,.9)', crown: 'rgba(255,214,10,.92)', lightning: 'rgba(255,230,0,.95)', bubble: 'rgba(251,191,36,.85)', moon: 'rgba(253,230,138,.9)', cloud: 'rgba(226,232,240,.85)', wind: 'rgba(186,230,253,.85)', earth: 'rgba(74,222,128,.85)', planet: 'rgba(196,181,253,.9)', rocket: 'rgba(251,113,133,.9)', alien: 'rgba(74,222,128,.9)', mountain: 'rgba(148,197,255,.85)', forest: 'rgba(74,222,128,.85)', desert: 'rgba(251,191,36,.9)', island: 'rgba(45,212,191,.9)', city: 'rgba(96,165,250,.85)', home: 'rgba(251,191,36,.85)', door: 'rgba(251,191,36,.85)', window: 'rgba(125,211,252,.85)', bridge: 'rgba(148,197,255,.85)', stairs: 'rgba(203,213,225,.8)', train: 'rgba(96,165,250,.85)', road: 'rgba(203,213,225,.8)', car: 'rgba(248,113,113,.9)', ship: 'rgba(56,189,248,.9)', plane: 'rgba(191,219,254,.9)', phone: 'rgba(74,222,128,.85)', computer: 'rgba(96,165,250,.9)', film: 'rgba(251,191,36,.85)', game: 'rgba(167,139,250,.9)', school: 'rgba(251,191,36,.85)', work: 'rgba(148,163,184,.85)', book: 'rgba(251,191,36,.85)', art: 'rgba(244,114,182,.9)', photo: 'rgba(125,211,252,.85)', letter: 'rgba(251,191,36,.85)', mirror: 'rgba(186,230,253,.9)', key: 'rgba(255,214,10,.92)', infinity: 'rgba(244,114,182,.9)', clock: 'rgba(125,211,252,.9)', magic: 'rgba(196,181,253,.95)', luck: 'rgba(74,222,128,.9)', dice: 'rgba(248,113,113,.9)', cards: 'rgba(248,113,113,.9)', trophy: 'rgba(255,214,10,.95)', ball: 'rgba(74,222,128,.9)', dance: 'rgba(244,114,182,.95)', party: 'rgba(251,191,36,.95)', birthday: 'rgba(244,114,182,.95)', coffee: 'rgba(217,119,6,.9)', candy: 'rgba(244,114,182,.95)', perfume: 'rgba(196,181,253,.9)', fashion: 'rgba(244,114,182,.9)', hat: 'rgba(251,191,36,.85)', ring: 'rgba(255,214,10,.95)', umbrella: 'rgba(96,165,250,.9)', kiss: 'rgba(255,90,165,.95)', smile: 'rgba(255,214,10,.92)', fear: 'rgba(148,163,184,.85)', shadow: 'rgba(100,116,139,.85)', light: 'rgba(255,224,102,.95)', voice: 'rgba(125,211,252,.9)', silence: 'rgba(148,163,184,.8)', heartbeat: 'rgba(255,51,72,.95)', hand: 'rgba(251,191,36,.85)', mask: 'rgba(167,139,250,.9)', ghost: 'rgba(226,232,240,.92)', butterfly: 'rgba(244,114,182,.95)', cat: 'rgba(251,191,36,.9)', dog: 'rgba(217,119,6,.9)', wolf: 'rgba(148,197,255,.9)', snake: 'rgba(74,222,128,.9)', fish: 'rgba(56,189,248,.9)', horse: 'rgba(217,119,6,.9)', bear: 'rgba(180,83,9,.9)', fox: 'rgba(249,115,22,.95)', rabbit: 'rgba(244,114,182,.9)', spider: 'rgba(148,163,184,.9)', bee: 'rgba(255,214,10,.95)', knife: 'rgba(203,213,225,.9)', bullet: 'rgba(251,191,36,.9)', sword: 'rgba(203,213,225,.92)', shield: 'rgba(96,165,250,.92)', bomb: 'rgba(248,113,113,.95)', ice: 'rgba(186,230,253,.95)', poison: 'rgba(74,222,128,.95)', medicine: 'rgba(248,113,113,.9)', stone: 'rgba(148,163,184,.85)', autumn: 'rgba(249,115,22,.95)', pumpkin: 'rgba(249,115,22,.95)', red: 'rgba(255,59,48,.95)', blue: 'rgba(10,132,255,.95)', green: 'rgba(48,209,88,.95)', pink: 'rgba(255,100,130,.95)', purple: 'rgba(191,90,242,.95)', yellow: 'rgba(255,214,10,.95)', orange: 'rgba(255,159,10,.95)', black: 'rgba(148,163,184,.9)', white: 'rgba(255,255,255,.95)', gray: 'rgba(174,174,178,.92)', brown: 'rgba(180,83,9,.92)'
  };
  var COLOR_CATEGORIES = ['red', 'blue', 'green', 'pink', 'purple', 'yellow', 'orange', 'black', 'white', 'gray', 'brown'];
  var OBJECTS = {
    death: '<svg viewBox="0 0 120 90"><ellipse cx="60" cy="80" rx="48" ry="8" fill="rgba(15,23,42,.55)"/><path d="M34 78V34c0-18 12-28 26-28s26 10 26 28v44z" fill="#64748b"/><path d="M42 78V36c0-13 8-22 18-22s18 9 18 22v42z" fill="#94a3b8"/><path d="M60 22v30M46 34h28" stroke="#e2e8f0" stroke-width="7" stroke-linecap="round"/><path d="M40 66l12-8m24 14-12-10" stroke="#475569" stroke-width="4" stroke-linecap="round"/><path d="M18 80c10-8 18-8 26 0m32 0c10-8 18-8 26 0" fill="none" stroke="#334155" stroke-width="6" stroke-linecap="round"/></svg>',
    injury: '<svg viewBox="0 0 120 90"><g transform="rotate(-24 60 45)"><rect x="14" y="31" width="92" height="28" rx="14" fill="#fde68a"/><rect x="14" y="31" width="92" height="10" rx="5" fill="rgba(255,255,255,.55)"/><g fill="#d97706"><circle cx="32" cy="45" r="3"/><circle cx="44" cy="45" r="3"/><circle cx="76" cy="45" r="3"/><circle cx="88" cy="45" r="3"/></g></g><g transform="rotate(24 60 45)" opacity=".96"><rect x="14" y="31" width="92" height="28" rx="14" fill="#fcd34d"/><rect x="14" y="31" width="92" height="10" rx="5" fill="rgba(255,255,255,.5)"/><g fill="#b45309"><circle cx="32" cy="45" r="3"/><circle cx="44" cy="45" r="3"/><circle cx="76" cy="45" r="3"/><circle cx="88" cy="45" r="3"/></g></g><rect x="44" y="29" width="32" height="32" rx="8" fill="#fff7ed" stroke="#fed7aa" stroke-width="3"/><path d="M60 36v18M51 45h18" stroke="#ff453a" stroke-width="7" stroke-linecap="round"/></svg>',
    diamond: '<svg viewBox="0 0 120 90"><path d="M28 18h64l18 24-50 42L10 42z" fill="#7dd3fc"/><path d="M28 18l14 24 18-24 18 24 14-24M10 42h100M42 42l18 42 18-42" fill="none" stroke="#fff" stroke-width="4"/></svg>',
    heart: '<svg viewBox="0 0 120 90"><path d="M60 82C28 58 14 42 14 27 14 13 24 5 36 5c10 0 19 6 24 15 5-9 14-15 24-15 12 0 22 8 22 22 0 15-14 31-46 55z" fill="#ff2d55"/><ellipse cx="38" cy="24" rx="12" ry="7" fill="rgba(255,255,255,.55)" transform="rotate(-24 38 24)"/></svg>',
    star: '<svg viewBox="0 0 120 90"><path d="M60 4l13 31 34 3-26 22 8 33-29-18-29 18 8-33L13 38l34-3z" fill="#ffd60a" stroke="#fff3b0" stroke-width="4" stroke-linejoin="round"/></svg>',
    flower: '<svg viewBox="0 0 120 90"><g fill="#f9a8d4"><ellipse cx="60" cy="20" rx="15" ry="20"/><ellipse cx="86" cy="42" rx="20" ry="15"/><ellipse cx="60" cy="64" rx="15" ry="20"/><ellipse cx="34" cy="42" rx="20" ry="15"/></g><circle cx="60" cy="42" r="15" fill="#ffd60a"/></svg>',
    music: '<svg viewBox="0 0 120 90"><path d="M48 68V18l42-9v48" fill="none" stroke="#c4b5fd" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="36" cy="70" rx="15" ry="11" fill="#a78bfa" transform="rotate(-18 36 70)"/><ellipse cx="78" cy="59" rx="15" ry="11" fill="#f472b6" transform="rotate(-18 78 59)"/></svg>',
    neon: '<svg viewBox="0 0 120 90"><rect x="14" y="18" width="92" height="52" rx="16" fill="rgba(8,47,73,.72)" stroke="#22d3ee" stroke-width="5"/><path d="M34 58V32l24 26V32m18 26V32h18m-18 13h15" fill="none" stroke="#f0abfc" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    eye: '<svg viewBox="0 0 120 90"><path d="M8 45c16-24 34-36 52-36s36 12 52 36c-16 24-34 36-52 36S24 69 8 45z" fill="#fff"/><circle cx="60" cy="45" r="22" fill="#0a84ff"/><circle cx="60" cy="45" r="10" fill="#111827"/><circle cx="67" cy="37" r="4" fill="#fff"/></svg>',
    bubble: '<svg viewBox="0 0 120 90"><g fill="rgba(186,230,253,.34)" stroke="#bae6fd" stroke-width="4"><circle cx="38" cy="58" r="20"/><circle cx="72" cy="38" r="26"/><circle cx="96" cy="66" r="14"/></g><circle cx="62" cy="28" r="5" fill="#fff"/></svg>',
    snow: '<svg viewBox="0 0 120 90"><g stroke="#e0f2fe" stroke-width="7" stroke-linecap="round"><path d="M60 8v74M24 24l72 42M96 24L24 66M60 8l-12 12m12-12 12 12M60 82l-12-12m12 12 12-12"/></g></svg>',
    dark: '<svg viewBox="0 0 120 90"><path d="M78 8a38 38 0 1 0 28 62A44 44 0 0 1 78 8z" fill="#334155" stroke="#94a3b8" stroke-width="4"/></svg>',
    moon: '<svg viewBox="0 0 120 90"><path d="M78 8a38 38 0 1 0 28 62A44 44 0 0 1 78 8z" fill="#fde68a"/><path d="M94 12l3 9 9 3-9 3-3 9-3-9-9-3 9-3z" fill="#fff"/></svg>',
    cloud: '<svg viewBox="0 0 120 90"><path d="M32 70h58a20 20 0 0 0 2-40 30 30 0 0 0-56-6A24 24 0 0 0 32 70z" fill="#e2e8f0"/><path d="M34 62h52" stroke="#fff" stroke-width="6" stroke-linecap="round"/></svg>',
    wind: '<svg viewBox="0 0 120 90"><g fill="none" stroke="#bae6fd" stroke-width="8" stroke-linecap="round"><path d="M14 30h58a14 14 0 1 0-14-14"/><path d="M8 52h76a14 14 0 1 1-14 14"/><path d="M22 72h42"/></g></svg>',
    earth: '<svg viewBox="0 0 120 90"><circle cx="60" cy="45" r="36" fill="#0a84ff"/><path d="M34 34c12-12 28-6 26 5-2 10-18 8-24 16-8-6-8-15-2-21zm42 2c12 2 16 14 8 22-9 8-24 2-22-9 1-8 7-14 14-13z" fill="#30d158"/></svg>',
    planet: '<svg viewBox="0 0 120 90"><circle cx="60" cy="45" r="28" fill="#a78bfa"/><ellipse cx="60" cy="50" rx="54" ry="15" fill="none" stroke="#f9a8d4" stroke-width="7" transform="rotate(-14 60 50)"/><circle cx="50" cy="36" r="6" fill="rgba(255,255,255,.55)"/></svg>',
    rocket: '<svg viewBox="0 0 120 90"><path d="M60 4c18 14 24 34 18 58H42C36 38 42 18 60 4z" fill="#f8fafc"/><circle cx="60" cy="34" r="11" fill="#38bdf8" stroke="#64748b" stroke-width="4"/><path d="M42 52L24 76l20-6m34-18 18 24-20-6" fill="#ff453a"/><path d="M52 66c2 12 14 12 16 0l-8 18z" fill="#ff9f0a"/></svg>',
    alien: '<svg viewBox="0 0 120 90"><path d="M34 42a26 20 0 0 1 52 0z" fill="#bae6fd"/><ellipse cx="60" cy="52" rx="52" ry="18" fill="#94a3b8"/><g fill="#30d158"><circle cx="34" cy="54" r="5"/><circle cx="60" cy="60" r="5"/><circle cx="86" cy="54" r="5"/></g></svg>',
    mountain: '<svg viewBox="0 0 120 90"><path d="M6 80L44 22l20 30 14-20 36 48z" fill="#64748b"/><path d="M44 22l10 15-10 6-9-7zM78 32l8 11-8 5-7-6z" fill="#fff"/></svg>',
    forest: '<svg viewBox="0 0 120 90"><g fill="#16a34a"><path d="M34 8l22 42H12z"/><path d="M72 2l26 50H46z"/><path d="M96 22l18 34H78z"/></g><g fill="#92400e"><rect x="30" y="50" width="8" height="28"/><rect x="68" y="52" width="9" height="30"/><rect x="92" y="56" width="7" height="22"/></g></svg>',
    desert: '<svg viewBox="0 0 120 90"><circle cx="88" cy="22" r="15" fill="#ffd60a"/><path d="M4 68c24-22 44-22 66-4 16 13 32 12 46 2v18H4z" fill="#f59e0b"/><path d="M8 76c28-14 52-12 78 2" fill="none" stroke="#fde68a" stroke-width="6" stroke-linecap="round"/></svg>',
    island: '<svg viewBox="0 0 120 90"><ellipse cx="60" cy="74" rx="48" ry="12" fill="#fde68a"/><path d="M60 72c-2-24 4-40 16-52" fill="none" stroke="#92400e" stroke-width="8" stroke-linecap="round"/><g fill="none" stroke="#22c55e" stroke-width="8" stroke-linecap="round"><path d="M76 20c-18-12-34-10-46 2m46-2c4-16 16-24 32-22m-32 22c16-8 30-4 40 8"/></g></svg>',
    city: '<svg viewBox="0 0 120 90"><g fill="#334155"><rect x="12" y="34" width="24" height="48"/><rect x="42" y="14" width="30" height="68"/><rect x="78" y="28" width="28" height="54"/></g><g fill="#fde68a"><rect x="20" y="44" width="7" height="7"/><rect x="52" y="26" width="7" height="7"/><rect x="62" y="42" width="7" height="7"/><rect x="88" y="40" width="7" height="7"/><rect x="88" y="56" width="7" height="7"/></g></svg>',
    home: '<svg viewBox="0 0 120 90"><path d="M14 44L60 8l46 36" fill="none" stroke="#b45309" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/><rect x="28" y="42" width="64" height="40" fill="#fef3c7"/><rect x="52" y="56" width="17" height="26" fill="#92400e"/><rect x="34" y="50" width="12" height="12" fill="#7dd3fc"/><rect x="76" y="50" width="12" height="12" fill="#7dd3fc"/></svg>',
    door: '<svg viewBox="0 0 120 90"><rect x="34" y="6" width="52" height="78" fill="#fde68a"/><path d="M42 12l38 8v58l-38 6z" fill="#92400e"/><circle cx="72" cy="48" r="4" fill="#ffd60a"/></svg>',
    window: '<svg viewBox="0 0 120 90"><rect x="24" y="8" width="72" height="74" rx="6" fill="#bae6fd" stroke="#f8fafc" stroke-width="7"/><path d="M60 8v74M24 45h72" stroke="#f8fafc" stroke-width="6"/><circle cx="78" cy="26" r="9" fill="#ffd60a"/></svg>',
    bridge: '<svg viewBox="0 0 120 90"><path d="M6 58c28-34 80-34 108 0" fill="none" stroke="#94a3b8" stroke-width="9" stroke-linecap="round"/><path d="M18 52v30m28-42v42m28-46v46m28-42v42" stroke="#cbd5e1" stroke-width="6"/><path d="M4 82h112" stroke="#38bdf8" stroke-width="7" stroke-linecap="round"/></svg>',
    stairs: '<svg viewBox="0 0 120 90"><path d="M12 82h24V62h24V42h24V22h24" fill="none" stroke="#cbd5e1" stroke-width="11" stroke-linejoin="round"/><path d="M18 62L96 16" stroke="#f59e0b" stroke-width="6" stroke-linecap="round"/></svg>',
    train: '<svg viewBox="0 0 120 90"><rect x="28" y="10" width="64" height="58" rx="14" fill="#2563eb"/><rect x="38" y="20" width="44" height="22" rx="6" fill="#bae6fd"/><circle cx="44" cy="56" r="6" fill="#fde68a"/><circle cx="76" cy="56" r="6" fill="#fde68a"/><path d="M36 84l14-16m34 16L70 68M28 84h64" stroke="#cbd5e1" stroke-width="6" stroke-linecap="round"/></svg>',
    road: '<svg viewBox="0 0 120 90"><path d="M42 84L56 8h10l14 76z" fill="#334155"/><path d="M60 14v12m1 12v14m1 14v16" stroke="#fde68a" stroke-width="6" stroke-linecap="round"/><path d="M12 84c18-20 26-42 30-76m66 76c-18-20-26-42-30-76" fill="none" stroke="#22c55e" stroke-width="7"/></svg>',
    car: '<svg viewBox="0 0 120 90"><path d="M14 58l10-22c3-7 9-11 17-11h30c10 0 18 5 24 14l7 10c7 2 10 6 10 12v10H8V62c0-2 2-4 6-4z" fill="#ff453a"/><path d="M34 36h34l14 16H24z" fill="#bae6fd"/><circle cx="32" cy="70" r="12" fill="#111827"/><circle cx="88" cy="70" r="12" fill="#111827"/><circle cx="32" cy="70" r="5" fill="#e5e7eb"/><circle cx="88" cy="70" r="5" fill="#e5e7eb"/></svg>',
    ship: '<svg viewBox="0 0 120 90"><path d="M60 8v48" stroke="#92400e" stroke-width="7" stroke-linecap="round"/><path d="M64 12l34 38H64z" fill="#f8fafc"/><path d="M56 20L28 50h28z" fill="#fde68a"/><path d="M14 58h92l-14 20H30z" fill="#b45309"/><path d="M8 84c12-8 24-8 36 0s24 8 36 0 24-8 32 0" fill="none" stroke="#38bdf8" stroke-width="6" stroke-linecap="round"/></svg>',
    plane: '<svg viewBox="0 0 120 90"><path d="M8 52c34-6 66-18 94-38 8-6 14 2 8 10-16 22-42 36-72 44l-18 12 4-20-16 4 8-12z" fill="#e2e8f0"/><path d="M46 50l-18 24 22-8m18-22 20 8-26 6" fill="#38bdf8"/></svg>',
    phone: '<svg viewBox="0 0 120 90"><rect x="42" y="6" width="38" height="78" rx="10" fill="#111827" stroke="#e5e7eb" stroke-width="4"/><rect x="48" y="16" width="26" height="52" rx="4" fill="#30d158"/><circle cx="61" cy="76" r="3" fill="#e5e7eb"/><path d="M88 28a18 18 0 0 1 0 26m10-36a30 30 0 0 1 0 46" fill="none" stroke="#30d158" stroke-width="6" stroke-linecap="round"/></svg>',
    computer: '<svg viewBox="0 0 120 90"><rect x="16" y="12" width="88" height="56" rx="8" fill="#111827" stroke="#94a3b8" stroke-width="5"/><path d="M34 30l-12 10 12 10m52-20 12 10-12 10m-18-24-12 28" fill="none" stroke="#30d158" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path d="M60 68v10m-22 6h44" stroke="#94a3b8" stroke-width="7" stroke-linecap="round"/></svg>',
    film: '<svg viewBox="0 0 120 90"><rect x="14" y="16" width="92" height="58" rx="8" fill="#111827" stroke="#f8fafc" stroke-width="5"/><g fill="#f8fafc"><rect x="22" y="24" width="8" height="10"/><rect x="22" y="42" width="8" height="10"/><rect x="90" y="24" width="8" height="10"/><rect x="90" y="42" width="8" height="10"/></g><path d="M52 32l24 13-24 13z" fill="#ffd60a"/></svg>',
    game: '<svg viewBox="0 0 120 90"><path d="M30 28h60c16 0 26 14 24 32-2 15-18 20-29 8l-7-8H42l-7 8c-11 12-27 7-29-8C4 42 14 28 30 28z" fill="#7c3aed"/><path d="M34 42v20m-10-10h20" stroke="#fff" stroke-width="7" stroke-linecap="round"/><g fill="#f9a8d4"><circle cx="84" cy="42" r="6"/><circle cx="96" cy="54" r="6"/></g></svg>',
    school: '<svg viewBox="0 0 120 90"><path d="M14 38L60 12l46 26" fill="none" stroke="#b45309" stroke-width="10" stroke-linejoin="round"/><rect x="26" y="38" width="68" height="44" fill="#fde68a"/><circle cx="60" cy="34" r="11" fill="#fff" stroke="#92400e" stroke-width="4"/><path d="M60 27v8l6 4" stroke="#92400e" stroke-width="4" stroke-linecap="round"/><rect x="52" y="58" width="16" height="24" fill="#92400e"/></svg>',
    work: '<svg viewBox="0 0 120 90"><path d="M42 28v-8a10 10 0 0 1 10-10h16a10 10 0 0 1 10 10v8" fill="none" stroke="#92400e" stroke-width="8"/><rect x="14" y="28" width="92" height="54" rx="10" fill="#b45309"/><path d="M14 48h92" stroke="#92400e" stroke-width="7"/><rect x="50" y="42" width="20" height="14" rx="4" fill="#ffd60a"/></svg>',
    book: '<svg viewBox="0 0 120 90"><path d="M60 22C48 12 30 10 14 16v58c16-6 34-4 46 6 12-10 30-12 46-6V16c-16-6-34-4-46 6z" fill="#fef3c7" stroke="#b45309" stroke-width="5"/><path d="M60 22v58" stroke="#b45309" stroke-width="5"/></svg>',
    art: '<svg viewBox="0 0 120 90"><path d="M60 8a38 34 0 1 0 18 64c-8 0-10-8-4-13 5-5 2-13-6-13H48a14 14 0 0 1-14-14c0-13 12-24 26-24z" fill="#fde68a"/><g><circle cx="38" cy="34" r="8" fill="#ff453a"/><circle cx="62" cy="24" r="8" fill="#0a84ff"/><circle cx="82" cy="42" r="8" fill="#30d158"/><circle cx="42" cy="58" r="8" fill="#bf5af2"/></g></svg>',
    photo: '<svg viewBox="0 0 120 90"><rect x="14" y="12" width="92" height="66" rx="8" fill="#bae6fd" stroke="#f8fafc" stroke-width="6"/><circle cx="86" cy="30" r="10" fill="#ffd60a"/><path d="M18 74l28-30 18 18 14-12 24 24z" fill="#16a34a"/></svg>',
    letter: '<svg viewBox="0 0 120 90"><rect x="12" y="20" width="96" height="54" rx="8" fill="#fef3c7" stroke="#f59e0b" stroke-width="5"/><path d="M16 26l44 32 44-32" fill="none" stroke="#f59e0b" stroke-width="6" stroke-linejoin="round"/></svg>',
    mirror: '<svg viewBox="0 0 120 90"><rect x="34" y="6" width="52" height="68" rx="24" fill="#bae6fd" stroke="#e2e8f0" stroke-width="7"/><path d="M44 62L76 18m-24 48L78 28" stroke="rgba(255,255,255,.75)" stroke-width="7" stroke-linecap="round"/><path d="M60 74v10m-18 2h36" stroke="#94a3b8" stroke-width="7" stroke-linecap="round"/></svg>',
    key: '<svg viewBox="0 0 120 90"><circle cx="38" cy="45" r="24" fill="none" stroke="#ffd60a" stroke-width="11"/><path d="M58 45h48m-14 0v18m14-18v12" stroke="#ffd60a" stroke-width="11" stroke-linecap="round"/></svg>',
    infinity: '<svg viewBox="0 0 120 90"><path d="M34 62c-16 0-26-10-26-22s10-22 24-22c22 0 34 44 56 44 14 0 24-10 24-22S102 18 88 18C66 18 54 62 34 62z" fill="none" stroke="#f472b6" stroke-width="10" stroke-linecap="round"/></svg>',
    clock: '<svg viewBox="0 0 120 90"><circle cx="60" cy="45" r="38" fill="#f8fafc" stroke="#38bdf8" stroke-width="7"/><path d="M60 45V24m0 21l16 10" stroke="#111827" stroke-width="7" stroke-linecap="round"/><circle cx="60" cy="45" r="5" fill="#ff453a"/></svg>',
    magic: '<svg viewBox="0 0 120 90"><path d="M24 78L78 24" stroke="#7c3aed" stroke-width="11" stroke-linecap="round"/><path d="M88 6l5 14 14 5-14 5-5 14-5-14-14-5 14-5z" fill="#ffd60a"/><path d="M38 18l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" fill="#f9a8d4"/></svg>',
    luck: '<svg viewBox="0 0 120 90"><g fill="#22c55e"><circle cx="42" cy="34" r="20"/><circle cx="78" cy="34" r="20"/><circle cx="42" cy="62" r="20"/><circle cx="78" cy="62" r="20"/></g><path d="M60 58c0 14-6 22-16 28" fill="none" stroke="#16a34a" stroke-width="7" stroke-linecap="round"/></svg>',
    dice: '<svg viewBox="0 0 120 90"><rect x="28" y="12" width="64" height="64" rx="14" fill="#f8fafc" stroke="#cbd5e1" stroke-width="5"/><g fill="#ff453a"><circle cx="46" cy="30" r="7"/><circle cx="74" cy="30" r="7"/><circle cx="60" cy="44" r="7"/><circle cx="46" cy="58" r="7"/><circle cx="74" cy="58" r="7"/></g></svg>',
    cards: '<svg viewBox="0 0 120 90"><rect x="24" y="16" width="48" height="64" rx="8" fill="#f8fafc" transform="rotate(-12 48 48)"/><rect x="52" y="12" width="48" height="64" rx="8" fill="#fff" stroke="#cbd5e1" stroke-width="4" transform="rotate(12 76 44)"/><path d="M76 62c-14-11-20-18-20-26 0-7 5-11 11-11 4 0 7 2 9 6 2-4 5-6 9-6 6 0 11 4 11 11 0 8-6 15-20 26z" fill="#ff2d55"/></svg>',
    trophy: '<svg viewBox="0 0 120 90"><path d="M36 10h48v24c0 18-10 30-24 30S36 52 36 34z" fill="#ffd60a"/><path d="M36 20H18c0 20 10 30 26 32M84 20h18c0 20-10 30-26 32" fill="none" stroke="#f59e0b" stroke-width="8"/><path d="M60 64v10m-20 10h40" stroke="#b45309" stroke-width="9" stroke-linecap="round"/></svg>',
    ball: '<svg viewBox="0 0 120 90"><circle cx="60" cy="45" r="38" fill="#f8fafc" stroke="#cbd5e1" stroke-width="5"/><path d="M60 28l16 12-6 19H50l-6-19z" fill="#111827"/><path d="M60 28V10m16 30l18-8M70 59l12 16M50 59L38 75M44 40L26 32" stroke="#64748b" stroke-width="5"/></svg>',
    dance: '<svg viewBox="0 0 120 90"><circle cx="60" cy="46" r="34" fill="#c4b5fd"/><path d="M28 34h64M26 52h68M44 16c-8 20-8 40 0 60m32-60c8 20 8 40 0 60M60 12v68" fill="none" stroke="rgba(255,255,255,.75)" stroke-width="4"/><path d="M60 12V4" stroke="#e2e8f0" stroke-width="6" stroke-linecap="round"/></svg>',
    party: '<svg viewBox="0 0 120 90"><ellipse cx="60" cy="34" rx="28" ry="32" fill="#f472b6"/><path d="M54 64h12l-6 8z" fill="#db2777"/><path d="M60 72c-8 6 8 8 0 14" fill="none" stroke="#e2e8f0" stroke-width="4"/><ellipse cx="48" cy="22" rx="8" ry="13" fill="rgba(255,255,255,.55)" transform="rotate(-18 48 22)"/></svg>',
    birthday: '<svg viewBox="0 0 120 90"><rect x="24" y="48" width="72" height="34" rx="8" fill="#f9a8d4"/><rect x="34" y="32" width="52" height="24" rx="7" fill="#fbcfe8"/><g stroke="#38bdf8" stroke-width="6" stroke-linecap="round"><path d="M44 32V18m16 14V14m16 18V18"/></g><g fill="#ffd60a"><ellipse cx="44" cy="12" rx="5" ry="8"/><ellipse cx="60" cy="8" rx="5" ry="8"/><ellipse cx="76" cy="12" rx="5" ry="8"/></g></svg>',
    coffee: '<svg viewBox="0 0 120 90"><path d="M28 34h58l-6 42H36z" fill="#f8fafc"/><path d="M86 42h8a14 14 0 0 1 0 28h-10" fill="none" stroke="#f8fafc" stroke-width="8"/><ellipse cx="57" cy="34" rx="29" ry="7" fill="#92400e"/><path d="M44 22c-6-6 6-8 0-14m22 14c-6-6 6-8 0-14" fill="none" stroke="#cbd5e1" stroke-width="5" stroke-linecap="round"/></svg>',
    candy: '<svg viewBox="0 0 120 90"><circle cx="60" cy="38" r="28" fill="#f472b6"/><path d="M60 38m-18 0a18 18 0 1 1 18 18 12 12 0 1 0-12-12" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round"/><path d="M60 66v20" stroke="#f8fafc" stroke-width="8" stroke-linecap="round"/></svg>',
    perfume: '<svg viewBox="0 0 120 90"><rect x="40" y="34" width="42" height="48" rx="10" fill="#c4b5fd"/><rect x="52" y="20" width="18" height="16" fill="#f9a8d4"/><rect x="48" y="8" width="26" height="14" rx="4" fill="#ffd60a"/><circle cx="61" cy="58" r="12" fill="rgba(255,255,255,.55)"/></svg>',
    fashion: '<svg viewBox="0 0 120 90"><path d="M12 34h96l-8 28a16 16 0 0 1-16 12H68a16 16 0 0 1-14-10l-2-6h-4l-2 6a16 16 0 0 1-14 10H20a16 16 0 0 1-16-12z" fill="#111827" stroke="#f472b6" stroke-width="5" stroke-linejoin="round"/><path d="M24 44l28 18m24-18l20 14" stroke="rgba(255,255,255,.45)" stroke-width="6" stroke-linecap="round"/></svg>',
    hat: '<svg viewBox="0 0 120 90"><path d="M34 58c0-26 12-42 26-42s26 16 26 42z" fill="#f59e0b"/><ellipse cx="60" cy="62" rx="52" ry="13" fill="#b45309"/><rect x="34" y="50" width="52" height="10" fill="#7c2d12"/></svg>',
    ring: '<svg viewBox="0 0 120 90"><circle cx="60" cy="58" r="26" fill="none" stroke="#ffd60a" stroke-width="10"/><path d="M42 18h36l10 14-28 22L32 32z" fill="#7dd3fc" stroke="#fff" stroke-width="4" stroke-linejoin="round"/></svg>',
    umbrella: '<svg viewBox="0 0 120 90"><path d="M12 48a48 38 0 0 1 96 0c-10-8-20-8-30 0-8-8-16-8-24 0-8-8-16-8-24 0-6-5-12-6-18 0z" fill="#0a84ff"/><path d="M60 12v56a12 12 0 0 1-24 0" fill="none" stroke="#e2e8f0" stroke-width="7" stroke-linecap="round"/></svg>',
    kiss: '<svg viewBox="0 0 120 90"><path d="M60 34c8-14 28-16 42-4-8 6-14 10-24 12 12 2 20 8 26 16-16 14-36 12-44-2-8 14-28 16-44 2 6-8 14-14 26-16-10-2-16-6-24-12 14-12 34-10 42 4z" fill="#ff2d55"/><path d="M28 50c20 6 44 6 64 0" fill="none" stroke="#881337" stroke-width="5" stroke-linecap="round"/></svg>',
    smile: '<svg viewBox="0 0 120 90"><circle cx="60" cy="45" r="38" fill="#ffd60a"/><circle cx="46" cy="38" r="5" fill="#111827"/><circle cx="74" cy="38" r="5" fill="#111827"/><path d="M38 56c12 14 32 14 44 0" fill="none" stroke="#111827" stroke-width="7" stroke-linecap="round"/></svg>',
    fear: '<svg viewBox="0 0 120 90"><circle cx="60" cy="45" r="38" fill="#e2e8f0"/><circle cx="45" cy="36" r="8" fill="#fff" stroke="#334155" stroke-width="4"/><circle cx="75" cy="36" r="8" fill="#fff" stroke="#334155" stroke-width="4"/><circle cx="45" cy="38" r="3" fill="#111827"/><circle cx="75" cy="38" r="3" fill="#111827"/><ellipse cx="60" cy="64" rx="10" ry="13" fill="#334155"/></svg>',
    shadow: '<svg viewBox="0 0 120 90"><circle cx="60" cy="30" r="20" fill="#1e293b"/><path d="M24 84c4-24 18-36 36-36s32 12 36 36z" fill="#1e293b"/><circle cx="60" cy="30" r="27" fill="none" stroke="rgba(148,163,184,.55)" stroke-width="5"/></svg>',
    light: '<svg viewBox="0 0 120 90"><circle cx="60" cy="40" r="27" fill="#fde68a"/><path d="M48 64h24l-4 14H52z" fill="#94a3b8"/><g stroke="#ffd60a" stroke-width="6" stroke-linecap="round"><path d="M60 4v10M24 16l7 8m58-8-7 8M14 44h12m68 0h12"/></g></svg>',
    voice: '<svg viewBox="0 0 120 90"><path d="M18 38h18l28-24v62L36 52H18z" fill="#38bdf8"/><path d="M76 30a22 22 0 0 1 0 30m12-42a38 38 0 0 1 0 54" fill="none" stroke="#bae6fd" stroke-width="7" stroke-linecap="round"/></svg>',
    silence: '<svg viewBox="0 0 120 90"><path d="M18 38h18l28-24v62L36 52H18z" fill="#94a3b8"/><path d="M76 32l28 28m0-28L76 60" stroke="#ff453a" stroke-width="8" stroke-linecap="round"/></svg>',
    heartbeat: '<svg viewBox="0 0 120 90"><path d="M8 48h28l10-24 16 48 12-24h38" fill="none" stroke="#ff2d55" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><path d="M92 28c-8-12-26-8-26 5 0 10 12 16 26 26 14-10 26-16 26-26 0-13-18-17-26-5z" fill="rgba(255,45,85,.28)" transform="translate(-14 -8) scale(.72)"/></svg>',
    hand: '<svg viewBox="0 0 120 90"><g fill="#fbbf24"><rect x="34" y="34" width="13" height="42" rx="7"/><rect x="50" y="18" width="13" height="58" rx="7"/><rect x="66" y="22" width="13" height="54" rx="7"/><rect x="82" y="34" width="13" height="42" rx="7"/><path d="M30 58c-14-4-20 8-12 18 7 9 22 12 36 12h28c14 0 20-10 18-24V58z"/></g></svg>',
    mask: '<svg viewBox="0 0 120 90"><path d="M14 28c30-12 62-12 92 0-4 30-22 46-46 46S18 58 14 28z" fill="#7c3aed"/><ellipse cx="42" cy="42" rx="12" ry="7" fill="#111827"/><ellipse cx="78" cy="42" rx="12" ry="7" fill="#111827"/><path d="M44 62c10 6 22 6 32 0" fill="none" stroke="#f9a8d4" stroke-width="5" stroke-linecap="round"/></svg>',
    ghost: '<svg viewBox="0 0 120 90"><path d="M32 82V42a28 30 0 0 1 56 0v40l-12-10-12 10-12-10-12 10z" fill="#f8fafc"/><circle cx="48" cy="42" r="5" fill="#111827"/><circle cx="72" cy="42" r="5" fill="#111827"/><ellipse cx="60" cy="58" rx="7" ry="10" fill="#334155"/></svg>',
    butterfly: '<svg viewBox="0 0 120 90"><g fill="#f472b6"><ellipse cx="36" cy="32" rx="28" ry="20" transform="rotate(-24 36 32)"/><ellipse cx="84" cy="32" rx="28" ry="20" transform="rotate(24 84 32)"/><ellipse cx="40" cy="62" rx="24" ry="17" transform="rotate(24 40 62)"/><ellipse cx="80" cy="62" rx="24" ry="17" transform="rotate(-24 80 62)"/></g><ellipse cx="60" cy="48" rx="8" ry="30" fill="#581c87"/><path d="M56 20C48 8 38 6 30 10m34 10c8-12 18-14 26-10" fill="none" stroke="#581c87" stroke-width="5" stroke-linecap="round"/></svg>',
    cat: '<svg viewBox="0 0 120 90"><path d="M32 34L24 8l28 16m36 0 28-16-8 26" fill="#f59e0b"/><circle cx="60" cy="50" r="34" fill="#fbbf24"/><circle cx="46" cy="46" r="5" fill="#111827"/><circle cx="74" cy="46" r="5" fill="#111827"/><path d="M54 60h12l-6 7zM18 58l24 4m-24 12 24-6m60-10-24 4m24 12-24-6" stroke="#92400e" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    dog: '<svg viewBox="0 0 120 90"><ellipse cx="28" cy="42" rx="16" ry="30" fill="#92400e" transform="rotate(18 28 42)"/><ellipse cx="92" cy="42" rx="16" ry="30" fill="#92400e" transform="rotate(-18 92 42)"/><circle cx="60" cy="48" r="34" fill="#d97706"/><ellipse cx="60" cy="62" rx="18" ry="13" fill="#fde68a"/><circle cx="46" cy="42" r="5" fill="#111827"/><circle cx="74" cy="42" r="5" fill="#111827"/><ellipse cx="60" cy="56" rx="8" ry="6" fill="#111827"/></svg>',
    wolf: '<svg viewBox="0 0 120 90"><path d="M34 30L24 6l30 18h12l30-18-10 24c8 10 8 24 0 36L60 86 34 66c-8-12-8-26 0-36z" fill="#64748b"/><path d="M42 62l18 18 18-18-18-8z" fill="#e2e8f0"/><circle cx="46" cy="44" r="5" fill="#fde68a"/><circle cx="74" cy="44" r="5" fill="#fde68a"/><ellipse cx="60" cy="70" rx="8" ry="6" fill="#111827"/></svg>',
    snake: '<svg viewBox="0 0 120 90"><path d="M14 68c24-34 44 12 66-18 10-14 22-14 30-4" fill="none" stroke="#22c55e" stroke-width="15" stroke-linecap="round"/><circle cx="104" cy="44" r="13" fill="#16a34a"/><circle cx="108" cy="40" r="3" fill="#fff"/><path d="M116 48l10-4m-10 4 10 5" stroke="#ff2d55" stroke-width="4" stroke-linecap="round"/></svg>',
    fish: '<svg viewBox="0 0 120 90"><path d="M14 45c18-24 44-34 68-24l24-16-8 40 8 40-24-16c-24 10-50 0-68-24z" fill="#38bdf8"/><circle cx="38" cy="40" r="6" fill="#111827"/><path d="M58 24c8 14 8 28 0 42" fill="none" stroke="#e0f2fe" stroke-width="6"/></svg>',
    horse: '<svg viewBox="0 0 120 90"><path d="M34 84L48 34l18-22 14 8-8 16 24 10-8 16-28-8-8 30z" fill="#b45309"/><path d="M48 34c-12 4-18 18-16 34l14-8c0-10 4-18 10-24z" fill="#451a03"/><circle cx="70" cy="30" r="4" fill="#111827"/><ellipse cx="90" cy="50" rx="7" ry="5" fill="#451a03"/></svg>',
    bear: '<svg viewBox="0 0 120 90"><circle cx="34" cy="24" r="16" fill="#92400e"/><circle cx="86" cy="24" r="16" fill="#92400e"/><circle cx="60" cy="50" r="36" fill="#b45309"/><ellipse cx="60" cy="62" rx="19" ry="14" fill="#fde68a"/><circle cx="46" cy="44" r="5" fill="#111827"/><circle cx="74" cy="44" r="5" fill="#111827"/><ellipse cx="60" cy="56" rx="8" ry="6" fill="#111827"/></svg>',
    fox: '<svg viewBox="0 0 120 90"><path d="M30 34L20 6l34 18h12l34-18-10 28c6 22-8 42-30 50C38 76 24 56 30 34z" fill="#f97316"/><path d="M34 58c8 14 16 22 26 26 10-4 18-12 26-26-10 4-18 2-26-6-8 8-16 10-26 6z" fill="#fff7ed"/><circle cx="46" cy="44" r="5" fill="#111827"/><circle cx="74" cy="44" r="5" fill="#111827"/><ellipse cx="60" cy="70" rx="7" ry="5" fill="#111827"/></svg>',
    rabbit: '<svg viewBox="0 0 120 90"><ellipse cx="44" cy="24" rx="12" ry="24" fill="#fbcfe8" transform="rotate(-12 44 24)"/><ellipse cx="76" cy="24" rx="12" ry="24" fill="#fbcfe8" transform="rotate(12 76 24)"/><circle cx="60" cy="58" r="30" fill="#f8fafc"/><circle cx="48" cy="54" r="4" fill="#111827"/><circle cx="72" cy="54" r="4" fill="#111827"/><path d="M54 66h12l-6 6z" fill="#f472b6"/></svg>',
    spider: '<svg viewBox="0 0 120 90"><g fill="none" stroke="#334155" stroke-width="7" stroke-linecap="round"><path d="M42 38L14 18m28 32L8 44m36 14L16 76m76-38 28-20M78 50l34-6M76 58l28 18"/></g><circle cx="60" cy="52" r="24" fill="#1e293b"/><circle cx="60" cy="28" r="15" fill="#334155"/><circle cx="54" cy="26" r="3" fill="#ff453a"/><circle cx="66" cy="26" r="3" fill="#ff453a"/></svg>',
    bee: '<svg viewBox="0 0 120 90"><ellipse cx="42" cy="24" rx="24" ry="14" fill="rgba(186,230,253,.75)" transform="rotate(-24 42 24)"/><ellipse cx="80" cy="24" rx="24" ry="14" fill="rgba(186,230,253,.75)" transform="rotate(24 80 24)"/><ellipse cx="60" cy="54" rx="34" ry="27" fill="#ffd60a"/><path d="M44 32c-6 14-6 30 0 44m32-44c6 14 6 30 0 44" fill="none" stroke="#111827" stroke-width="10"/></svg>',
    knife: '<svg viewBox="0 0 120 90"><path d="M18 74C44 70 78 44 104 8c4 34-18 62-52 72z" fill="#e2e8f0" stroke="#94a3b8" stroke-width="4"/><path d="M20 72L8 84" stroke="#92400e" stroke-width="13" stroke-linecap="round"/></svg>',
    bullet: '<svg viewBox="0 0 120 90"><path d="M38 78V38c0-18 10-30 22-34 12 4 22 16 22 34v40z" fill="#f59e0b"/><path d="M38 58h44v20H38z" fill="#b45309"/><path d="M48 30c4-10 8-16 12-20" fill="none" stroke="#fde68a" stroke-width="6" stroke-linecap="round"/></svg>',
    sword: '<svg viewBox="0 0 120 90"><path d="M92 6l-54 54 12 12L104 18z" fill="#e2e8f0" stroke="#94a3b8" stroke-width="4"/><path d="M34 58l28 28" stroke="#ffd60a" stroke-width="10" stroke-linecap="round"/><path d="M42 66L18 90" stroke="#92400e" stroke-width="12" stroke-linecap="round"/></svg>',
    shield: '<svg viewBox="0 0 120 90"><path d="M60 6l42 14v28c0 24-18 38-42 48C36 86 18 72 18 48V20z" fill="#2563eb" stroke="#bfdbfe" stroke-width="5" stroke-linejoin="round"/><path d="M60 24l7 16 17 2-13 11 4 17-15-9-15 9 4-17-13-11 17-2z" fill="#ffd60a"/></svg>',
    bomb: '<svg viewBox="0 0 120 90"><circle cx="54" cy="56" r="32" fill="#1e293b"/><rect x="66" y="20" width="20" height="16" rx="5" fill="#64748b" transform="rotate(28 76 28)"/><path d="M82 20c8-10 18-10 26-2" fill="none" stroke="#f59e0b" stroke-width="6" stroke-linecap="round"/><path d="M104 6l4 10 10 3-10 4-4 10-4-10-10-4 10-3z" fill="#ffd60a"/><ellipse cx="42" cy="44" rx="10" ry="7" fill="rgba(255,255,255,.45)" transform="rotate(-24 42 44)"/></svg>',
    ice: '<svg viewBox="0 0 120 90"><g fill="#bae6fd" stroke="#e0f2fe" stroke-width="4" stroke-linejoin="round"><path d="M60 6l18 34-18 44L42 40z"/><path d="M28 28l24 12-12 38-22-28z"/><path d="M92 28L68 40l12 38 22-28z"/></g></svg>',
    poison: '<svg viewBox="0 0 120 90"><path d="M50 8h20v22l18 34a14 14 0 0 1-12 20H44a14 14 0 0 1-12-20l18-34z" fill="rgba(186,230,253,.45)" stroke="#e2e8f0" stroke-width="5"/><path d="M40 58h40l8 14a8 8 0 0 1-7 12H39a8 8 0 0 1-7-12z" fill="#22c55e"/><circle cx="52" cy="68" r="5" fill="#bbf7d0"/><circle cx="70" cy="76" r="4" fill="#bbf7d0"/></svg>',
    medicine: '<svg viewBox="0 0 120 90"><rect x="22" y="30" width="76" height="34" rx="17" fill="#f8fafc" transform="rotate(-24 60 47)"/><path d="M60 18v58" stroke="#ff453a" stroke-width="34" transform="rotate(-24 60 47)" opacity=".92"/><path d="M34 66l52-38" stroke="rgba(255,255,255,.65)" stroke-width="6" stroke-linecap="round"/></svg>',
    stone: '<svg viewBox="0 0 120 90"><path d="M18 72l12-38 34-22 38 18 8 42z" fill="#64748b"/><path d="M30 34l34 18 38-22M64 52l-8 20m8-20 46 20" fill="none" stroke="#cbd5e1" stroke-width="5" stroke-linejoin="round"/></svg>',
    autumn: '<svg viewBox="0 0 120 90"><path d="M88 10C54 14 28 38 24 76c38-4 62-30 64-66z" fill="#f97316"/><path d="M28 76C44 52 64 32 88 14" fill="none" stroke="#7c2d12" stroke-width="6" stroke-linecap="round"/><path d="M44 58l18-4m-8-14 16-2" stroke="#fdba74" stroke-width="5" stroke-linecap="round"/></svg>',
    pumpkin: '<svg viewBox="0 0 120 90"><ellipse cx="60" cy="52" rx="44" ry="34" fill="#f97316"/><ellipse cx="38" cy="52" rx="24" ry="34" fill="rgba(251,146,60,.75)"/><ellipse cx="82" cy="52" rx="24" ry="34" fill="rgba(251,146,60,.75)"/><path d="M60 20c0-10 6-16 16-18" fill="none" stroke="#16a34a" stroke-width="9" stroke-linecap="round"/><path d="M38 44l12-8 2 14zm44 0-12-8-2 14zM36 66c14 10 34 10 48 0l-8 12H44z" fill="#451a03"/></svg>'
  };
  function norm(value) { return String(value || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, ''); }
  function categoryFor(word) {
    var value = norm(word);
    if (!value) return '';
    if (value.indexOf('умерен') === 0) return '';
    for (var i = 0; i < CATEGORIES.length; i++) {
      var stems = CATEGORIES[i][1];
      for (var j = 0; j < stems.length; j++) if (value.indexOf(stems[j]) !== -1) return CATEGORIES[i][0];
    }
    return '';
  }
  function el(cls, text) { var node = document.createElement('span'); node.className = cls; if (text) node.textContent = text; return node; }
  function svgEl(cls, markup) { var node = el(cls); node.innerHTML = markup; return node; }
  function rand(min, max) { return min + Math.random() * (max - min); }
  function burst(root, cls, symbols, count, dxMin, dxMax, dyMin, dyMax) {
    for (var i = 0; i < count; i++) {
      var particle = el('claude-fx-particle ' + cls, symbols[i % symbols.length]);
      particle.style.setProperty('--x', rand(-78, 78).toFixed(0) + 'px');
      particle.style.setProperty('--dx', rand(dxMin, dxMax).toFixed(0) + 'px');
      particle.style.setProperty('--dy', rand(dyMin, dyMax).toFixed(0) + 'px');
      particle.style.setProperty('--rot', rand(-95, 95).toFixed(0) + 'deg');
      particle.style.setProperty('--scale', rand(.65, 1.35).toFixed(2));
      particle.style.setProperty('--delay', (i * 12).toFixed(0) + 'ms');
      root.appendChild(particle);
    }
  }
  function objectSvg(cls, markup) { return svgEl('claude-fx-object ' + cls, markup); }
  function build(category) {
    var root = el('claude-word-effect fx-' + category);
    root.setAttribute('aria-hidden', 'true');
    if (category === 'chain') {
      
      var chain = el('claude-chain-3d');
      var chainY = [30, 14, 5, 0, 0, 5, 14, 30, 46];
      var chainR = [-34, 28, -24, 24, -24, 24, -28, 34, -16];
      for (var ci = 0; ci < 9; ci++) {
        var link = el('claude-chain-link');
        link.style.setProperty('--i', ci);
        link.style.setProperty('--x', (ci * 12.5) + '%');
        link.style.setProperty('--y', chainY[ci] + 'px');
        link.style.setProperty('--r', chainR[ci] + 'deg');
        chain.appendChild(link);
      }
      chain.appendChild(el('claude-chain-lock'));
      root.appendChild(chain);
      burst(root, 'fx-symbol', ['✦', '✧'], 4, -55, 55, -80, -35);
    } else if (category === 'money') {
      burst(root, 'fx-coin', [''], 8, -85, 85, -135, -60);
      burst(root, 'fx-bill', [''], 5, -95, 95, -120, -55);
    } else if (category === 'crown') {
      root.appendChild(svgEl('claude-crown-svg', '<svg viewBox="0 0 120 76" aria-hidden="true"><path d="M10 62 L18 20 L42 42 L60 10 L78 42 L102 20 L110 62 Z" fill="#ffd60a" stroke="#fff3b0" stroke-width="4" stroke-linejoin="round"/><rect x="10" y="60" width="100" height="10" rx="5" fill="#f5b301"/><circle cx="18" cy="16" r="7" fill="#ffe066"/><circle cx="60" cy="7" r="8" fill="#ffe066"/><circle cx="102" cy="16" r="7" fill="#ffe066"/><circle cx="38" cy="52" r="6" fill="#ff2d55"/><circle cx="60" cy="48" r="7" fill="#30d158"/><circle cx="82" cy="52" r="6" fill="#0a84ff"/></svg>'));
      burst(root, 'fx-symbol', ['✦', '✧', '●'], 14, -80, 80, -105, -45);
    } else if (category === 'lightning') {
      root.appendChild(svgEl('claude-lightning-svg', '<svg viewBox="0 0 64 110" aria-hidden="true"><path d="M38 2 L8 58 L28 58 L18 108 L58 42 L36 42 Z" fill="#ffe600" stroke="#ffffff" stroke-width="4" stroke-linejoin="round"/></svg>'));
      burst(root, 'fx-symbol', ['✦', '✧'], 12, -80, 80, -95, -35);
    } else if (category === 'wings') {
      root.appendChild(svgEl('claude-wings-svg', '<svg viewBox="0 0 240 90" aria-hidden="true"><path d="M118 42 C82 8 42 4 8 28 C38 32 50 46 60 64 C76 48 96 43 118 50 Z" fill="rgba(255,255,255,.94)"/><path d="M122 42 C158 8 198 4 232 28 C202 32 190 46 180 64 C164 48 144 43 122 50 Z" fill="rgba(255,255,255,.94)"/><path d="M112 52 C88 34 58 30 34 40 M128 52 C152 34 182 30 206 40" fill="none" stroke="rgba(160,190,255,.75)" stroke-width="4" stroke-linecap="round"/></svg>'));
      burst(root, 'fx-symbol', ['✦', '❧'], 10, -75, 75, -90, -40);
    } else if (category === 'angel') {
      root.appendChild(el('claude-halo'));
      burst(root, 'fx-symbol', ['❧', '✦', '♡'], 14, -75, 75, -105, -45);
    } else if (category === 'sea') {
      root.appendChild(svgEl('claude-sea-svg', '<svg viewBox="0 0 220 42" aria-hidden="true"><path d="M2 24 Q28 4 55 24 T108 24 T161 24 T218 24" fill="none" stroke="#64d2ff" stroke-width="6" stroke-linecap="round"/><path d="M2 36 Q28 20 55 36 T108 36 T161 36 T218 36" fill="none" stroke="rgba(100,210,255,.45)" stroke-width="4" stroke-linecap="round"/></svg>'));
      burst(root, 'fx-symbol', ['●', '○', '✦'], 14, -80, 80, -95, -40);
    } else if (category === 'sun') {
      root.appendChild(el('claude-sun'));
      burst(root, 'fx-symbol', ['✦', '✧'], 12, -80, 80, -100, -45);
    } else if (category === 'fire') {
      burst(root, 'fx-flame', [''], 14, -45, 45, -125, -65);
      burst(root, 'fx-symbol', ['✦', '●'], 14, -70, 70, -135, -65);
    } else if (category === 'rain') {
      burst(root, 'fx-rain-drop', [''], 24, -22, 22, 80, 145);
    } else if (category === 'blood') {
      burst(root, 'fx-blood-drop', [''], 14, -35, 35, 70, 130);
    } else if (category === 'speed') {
      burst(root, 'fx-streak', [''], 16, 120, 230, -28, 28);
    } else if (category === 'smoke') {
      burst(root, 'fx-smoke-puff', [''], 15, -55, 55, -125, -60);
    } else if (OBJECTS[category]) {
      root.appendChild(objectSvg('fx-' + category, OBJECTS[category]));
      if (['dance', 'party', 'birthday'].includes(category)) burst(root, 'fx-confetti', [''], 16, -85, 85, -125, -55);
      else if (category === 'autumn') burst(root, 'fx-leaf', [''], 14, -80, 80, 35, 105);
      else if (['ice', 'mirror', 'death', 'injury'].includes(category)) burst(root, 'fx-shard', [''], 12, -80, 80, -105, -40);
      else burst(root, 'fx-orb', [''], 9, -78, 78, -112, -48);
    } else if (COLOR_CATEGORIES.includes(category)) {
      burst(root, 'fx-orb fx-orb-large', [''], 16, -85, 85, -125, -55);
    } else if (BURSTS[category]) {
      var config = BURSTS[category];
      burst(root, 'fx-symbol', config.symbols, config.count, -80, 80, config.dy[0], config.dy[1]);
    }
    return root;
  }
  function clearWord(word) {
    if (!word) return;
    if (word._claudeFxTimer) { clearTimeout(word._claudeFxTimer); word._claudeFxTimer = null; }
    word.querySelectorAll('.claude-word-effect').forEach(function (fx) { fx.remove(); });
    CATEGORIES.forEach(function (item) { word.classList.remove('fx-word-' + item[0]); });
    word.classList.remove('fx-early', 'fx-word-colored');
    word.style.removeProperty('--fx-glow');
    delete word.dataset.claudeFx;
    delete word.dataset.claudeFxState;
  }
  function prepareWord(word) {
    var category = categoryFor(word.textContent);
    if (!category) return null;
    var key = category + ':' + norm(word.textContent);
    var fx = word.querySelector('.claude-word-effect');
    if (!fx || word.dataset.claudeFx !== key) {
      clearWord(word);
      fx = build(category);
      fx.classList.add('fx-prepared');
      word.dataset.claudeFx = key;
      word.dataset.claudeFxState = 'prepared';
      word.classList.add('fx-word-' + category);
      word.classList.add('fx-word-colored');
      word.style.setProperty('--fx-glow', COLORS[category] || 'rgba(255,255,255,.55)');
      word.appendChild(fx);
    }
    return word;
  }
  function activateWord(word) {
    if (!word || word.dataset.claudeFxState === 'live') return;
    if (word._claudeFxTimer) { clearTimeout(word._claudeFxTimer); word._claudeFxTimer = null; }
    if (word.dataset.claudeFxState === 'leaving') clearWord(word);
    if (!prepareWord(word)) return;
    var fx = word.querySelector('.claude-word-effect');
    if (fx) fx.classList.remove('fx-prepared', 'fx-leaving');
    word.dataset.claudeFxState = 'live';
  }
  function leaveWord(word) {
    if (!word || word.dataset.claudeFxState !== 'live') return;
    var fx = word.querySelector('.claude-word-effect');
    word.dataset.claudeFxState = 'leaving';
    word.classList.remove('fx-early');
    if (fx) fx.classList.add('fx-leaving');
    word._claudeFxTimer = setTimeout(function () { clearWord(word); }, 520);
  }
  var fxCandidates = [];
  var fxActiveLine = null;
  var fxOverlay = document.querySelector('.karaoke');
  function prepareLine(line) {
    if (!line) return;
    line.querySelectorAll('.k-word').forEach(function (word) {
      if (prepareWord(word) && fxCandidates.indexOf(word) === -1) fxCandidates.push(word);
    });
  }
  function scan() {
    var overlay = document.querySelector('.karaoke[data-mode=claude]');
    if (!overlay || overlay.hidden) return;
    var line = overlay.querySelector('.k-line.active');
    if (line && line !== fxActiveLine) {
      fxActiveLine = line;
      prepareLine(line);
      prepareLine(line.nextElementSibling);
      fxCandidates = fxCandidates.filter(function (word) { return word.isConnected; });
    }
    var activeWord = overlay.querySelector('.k-line.active .k-word.word-active');
    if (activeWord && categoryFor(activeWord.textContent)) activateWord(activeWord);
  }
  function tick() {
    requestAnimationFrame(tick);
    var tickNow = performance.now();
    if (tick._last && tickNow - tick._last < 33) return;
    tick._last = tickNow;
    if (!fxOverlay || fxOverlay.hidden || fxOverlay.dataset.mode !== 'claude' || typeof audio === 'undefined') return;
    var line = fxOverlay.querySelector('.k-line.active');
    if (line && line !== fxActiveLine) scan();
    var now = typeof lyricsSyncTime === 'function' ? lyricsSyncTime() : (audio.currentTime || 0);
    fxCandidates.forEach(function (word) {
      var start = Number(word.dataset.start);
      var end = Number(word.dataset.end);
      if (!isFinite(start) || !isFinite(end)) return;
      if (now >= start - 0.38 && now <= end + 0.82) activateWord(word);
      else if (word.dataset.claudeFxState === 'live') leaveWord(word);
      word.classList.toggle('fx-early', now >= start - 0.14 && now <= end + 0.18);
    });
  }
  var scanQueued = false;
  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(function () { scanQueued = false; scan(); });
  }
  scan();
  var karaokeRoot = document.querySelector('.karaoke');
  if (karaokeRoot) new MutationObserver(queueScan).observe(karaokeRoot, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'data-mode'] });
})();

/* profile-island-js */
(function () {
  const profile = document.querySelector('.profile');
  const avatar = document.getElementById('profileAvatar');
  const nameEl = document.getElementById('profileName');
  const statusEl = document.getElementById('accountStatus');
  if (!profile || !avatar || !nameEl || !statusEl) return;
  const textWrap = profile.querySelector('div');
  if (textWrap) textWrap.classList.add('profile-text');
  avatar.dataset.initial = (avatar.textContent || '').trim();
  avatar.innerHTML = '<span class=profile-wave></span><span class=profile-wave></span><span class=profile-wave></span><span class=profile-eyes aria-hidden=true><i class="profile-brow brow-left"></i><i class="profile-brow brow-right"></i><i class="profile-eye eye-left"></i><i class="profile-eye eye-right"></i><i class=profile-mouth></i></span><span class=siri-orb aria-hidden=true><i></i></span>';
  const panel = document.createElement('div');
  panel.className = 'siri-panel';
  panel.setAttribute('aria-hidden', 'true');
  panel.innerHTML = '<div class=siri-panel-head><span class=siri-mini-orb><i></i></span><strong>Siri</strong></div><div class=siri-field><div class=siri-field-text><strong class=siri-panel-name></strong><small class=siri-panel-status></small></div><span class=siri-send aria-hidden=true>↑</span></div>';
  profile.appendChild(panel);
  const panelName = panel.querySelector('.siri-panel-name');
  const panelStatus = panel.querySelector('.siri-panel-status');
  profile.dataset.emotion = 'calm'; profile.dataset.characterName = 'Вайбик'; profile.title = 'Вайбик';
  profile.setAttribute('role', 'button');
  profile.setAttribute('tabindex', '0');
  let happyUntil = 0;
  let bassSmooth = 0;
  let lastPaint = 0;
  function isApple() { return document.body.dataset.theme === 'apple'; }
  function updatePanel() {
    panelName.textContent = 'Siri';
    panelStatus.textContent = statusEl.textContent;
    profile.setAttribute('aria-label', nameEl.textContent + '. ' + statusEl.textContent);
  }
  function closeSiri() {
    profile.classList.remove('siri-open');
    profile.setAttribute('aria-expanded', 'false');
    panel.setAttribute('aria-hidden', 'true');
  }
  function toggleSiri() {
    updatePanel();
    const open = !profile.classList.contains('siri-open');
    profile.classList.toggle('siri-open', open);
    profile.setAttribute('aria-expanded', open ? 'true' : 'false');
    panel.setAttribute('aria-hidden', open ? 'false' : 'true');
  }
  function blink() {
    profile.classList.add('is-blinking');
    setTimeout(function () { profile.classList.remove('is-blinking'); }, 145);
  }
  function scheduleBlink() {
    setTimeout(function () {
      blink();
      if (Math.random() < 0.22) setTimeout(blink, 285);
      scheduleBlink();
    }, 2300 + Math.random() * 2800);
  }
  updatePanel();
  scheduleBlink();
  new MutationObserver(function () {
    updatePanel();
    profile.classList.remove('is-updated');
    void profile.offsetWidth;
    profile.classList.add('is-updated');
    setTimeout(function () { profile.classList.remove('is-updated'); }, 950);
  }).observe(nameEl, { childList: true, characterData: true, subtree: true });
  new MutationObserver(function () {
    updatePanel();
    profile.classList.remove('is-updated');
    void profile.offsetWidth;
    profile.classList.add('is-updated');
    setTimeout(function () { profile.classList.remove('is-updated'); }, 950);
  }).observe(statusEl, { childList: true, characterData: true, subtree: true });
  new MutationObserver(function () { if (!isApple()) closeSiri(); }).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  profile.addEventListener('click', function (event) {
    if (event.target.closest('.siri-panel')) return;
    if (isApple()) { toggleSiri(); return; }
    happyUntil = Date.now() + 1100;
    blink();
    profile.classList.add('wave-burst');
    setTimeout(function () { profile.classList.remove('wave-burst'); }, 760);
  });
  profile.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    profile.click();
  });
  document.addEventListener('click', function (event) { if (!profile.contains(event.target)) closeSiri(); });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape') closeSiri(); });
  const main = document.querySelector('main');
  if (main) main.addEventListener('scroll', closeSiri, { passive: true });
  window.addEventListener('wheel', closeSiri, { passive: true });
  window.addEventListener('touchmove', closeSiri, { passive: true });
  window.addEventListener('blur', closeSiri);
  document.addEventListener('visibilitychange', function () { if (document.hidden) closeSiri(); });
  function readBass() {
    if (!playing || audio.paused || audio.ended || !eqAnalyser || !eqFreqData) return 0;
    eqAnalyser.getByteFrequencyData(eqFreqData);
    let sum = 0;
    const from = 1;
    const to = Math.min(7, eqFreqData.length);
    for (let i = from; i < to; i++) sum += eqFreqData[i];
    const average = sum / Math.max(1, (to - from) * 255);
    return Math.min(1, Math.pow(average * 1.45, 1.2));
  }
  function tick(now) {
    requestAnimationFrame(tick);
    if (document.hidden || now - lastPaint < 48) return;
    lastPaint = now;
    const target = readBass();
    bassSmooth += (target - bassSmooth) * (target > bassSmooth ? 0.42 : 0.12);
    profile.style.setProperty('--profile-bass', bassSmooth.toFixed(3));
    avatar.style.setProperty('--pupil-x', (Math.sin(now / 850) * 1.4 + bassSmooth * 0.8).toFixed(2) + 'px');
    avatar.style.setProperty('--pupil-y', (Math.cos(now / 1050) * 0.9 - bassSmooth * 1.1).toFixed(2) + 'px');
    let emotion = 'calm';
    if (Date.now() < happyUntil) emotion = 'happy';
    else if (!playing || audio.paused) emotion = 'sleepy';
    else if (bassSmooth > 0.46) emotion = 'excited';
    else if (bassSmooth > 0.2) emotion = 'happy';
    if (profile.dataset.emotion !== emotion) profile.dataset.emotion = emotion;
  }
  requestAnimationFrame(tick);
})();

/* profile-island-physics-js */
(function () {
  const profile = document.querySelector('.profile');
  const main = document.querySelector('main');
  if (!profile) return;
  profile.classList.add('profile-physics');
  let x = 0;
  let y = 0;
  let vx = 0;
  let vy = 0;
  let homeLeft = 0;
  let homeTop = 0;
  let width = 0;
  let height = 0;
  let dragging = false;
  let flying = false;
  let springing = false;
  let moved = false;
  let suppressClick = false;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let startOffsetX = 0;
  let startOffsetY = 0;
  let lastX = 0;
  let lastY = 0;
  let lastTime = 0;
  let pointerVx = 0;
  let pointerVy = 0;
  let squash = 0;
  let lastFloatX = 0;
  let lastFloatY = 0;
  let lastFrame = performance.now();
  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
  function isApple() { return document.body.dataset.theme === 'apple'; }
  try {
    const saved = JSON.parse(localStorage.getItem('profileIslandPosition') || 'null');
    if (saved && isFinite(saved.x) && isFinite(saved.y)) { x = saved.x; y = saved.y; }
  } catch (error) {}
  function measureHome() {
    const rect = profile.getBoundingClientRect();
    homeLeft = rect.left - x - lastFloatX;
    homeTop = rect.top - y - lastFloatY;
    width = profile.offsetWidth || rect.width;
    height = profile.offsetHeight || rect.height;
  }
  function bounds() {
    const clip = main ? main.getBoundingClientRect() : { left: 0, right: window.innerWidth };
    const minX = clip.left + 12 - homeLeft;
    const minY = 12 - homeTop;
    return {
      minX: minX,
      maxX: Math.max(minX, clip.right - 12 - homeLeft - width),
      minY: minY,
      maxY: Math.max(minY, window.innerHeight - 12 - homeTop - height)
    };
  }
  function clampPosition() {
    const b = bounds();
    x = clamp(x, b.minX, b.maxX);
    y = clamp(y, b.minY, b.maxY);
  }
  function savePosition() {
    try { localStorage.setItem('profileIslandPosition', JSON.stringify({ x: Math.round(x), y: Math.round(y) })); } catch (error) {}
  }
  if (!isApple()) {
    profile.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    measureHome();
    clampPosition();
  }
  function endDrag(event, cancelled) {
    if (!dragging || event.pointerId !== pointerId) return;
    dragging = false;
    pointerId = null;
    profile.classList.remove('is-dragging'); profile.classList.remove('is-panicking');
    if (!moved) return;
    suppressClick = true;
    setTimeout(function () { suppressClick = false; }, 350);
    if (cancelled) { savePosition(); return; }
    if (performance.now() - lastTime > 90) { pointerVx = 0; pointerVy = 0; }
    vx = clamp(pointerVx, -36, 36);
    vy = clamp(pointerVy, -36, 36);
    flying = Math.hypot(vx, vy) > 0.9;
    springing = false;
    if (!flying) savePosition();
  }
  profile.addEventListener('pointerdown', function (event) {
    if (isApple() || event.button !== 0 || event.isPrimary === false) return;
    if (event.target.closest && event.target.closest('.siri-panel')) return;
    measureHome();
    dragging = true;
    flying = false;
    springing = false;
    moved = false;
    pointerId = event.pointerId;
    startX = lastX = event.clientX;
    startY = lastY = event.clientY;
    startOffsetX = x;
    startOffsetY = y;
    lastTime = performance.now();
    pointerVx = 0;
    pointerVy = 0;
    profile.classList.add('is-dragging');
    try { profile.setPointerCapture(pointerId); } catch (error) {}
  });
  profile.addEventListener('pointermove', function (event) {
    if (!dragging || event.pointerId !== pointerId) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (Math.hypot(dx, dy) > 5) moved = true;
    if (!moved) return;
    profile.classList.add('is-panicking');
    event.preventDefault();
    x = startOffsetX + dx;
    y = startOffsetY + dy;
    clampPosition();
    const now = performance.now();
    const dt = Math.max(1, now - lastTime);
    const instantVx = (event.clientX - lastX) / dt * 16.667;
    const instantVy = (event.clientY - lastY) / dt * 16.667;
    pointerVx = pointerVx * 0.62 + instantVx * 0.38;
    pointerVy = pointerVy * 0.62 + instantVy * 0.38;
    lastX = event.clientX;
    lastY = event.clientY;
    lastTime = now;
  });
  profile.addEventListener('pointerup', function (event) { endDrag(event, false); });
  profile.addEventListener('pointercancel', function (event) { endDrag(event, true); });
  document.addEventListener('click', function (event) {
    if (!suppressClick || !profile.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick = false;
  }, true);
  profile.addEventListener('dblclick', function () {
    if (isApple()) return;
    dragging = false;
    flying = false;
    springing = true;
    vx = 0;
    vy = 0;
    profile.classList.remove('is-dragging'); profile.classList.remove('is-panicking');
  });
  window.addEventListener('resize', function () {
    if (isApple()) return;
    measureHome();
    clampPosition();
    savePosition();
  });
  new MutationObserver(function () {
    if (isApple()) {
      dragging = false;
      flying = false;
      springing = false;
      profile.classList.remove('is-dragging'); profile.classList.remove('is-panicking');
      profile.style.transform = '';
    } else {
      profile.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
      requestAnimationFrame(function () { measureHome(); clampPosition(); });
    }
  }).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = clamp((now - lastFrame) / 16.667, 0.25, 2.5);
    lastFrame = now;
    if (isApple()) return;
    width = profile.offsetWidth || width;
    height = profile.offsetHeight || height;
    if (flying) {
      x += vx * dt;
      y += vy * dt;
      const friction = Math.pow(0.94, dt);
      vx *= friction;
      vy *= friction;
      const b = bounds();
      if (x < b.minX) { x = b.minX; squash = Math.min(1, Math.abs(vx) / 16); vx = Math.abs(vx) * 0.72; }
      else if (x > b.maxX) { x = b.maxX; squash = Math.min(1, Math.abs(vx) / 16); vx = -Math.abs(vx) * 0.72; }
      if (y < b.minY) { y = b.minY; squash = Math.min(1, Math.abs(vy) / 16); vy = Math.abs(vy) * 0.72; }
      else if (y > b.maxY) { y = b.maxY; squash = Math.min(1, Math.abs(vy) / 16); vy = -Math.abs(vy) * 0.72; }
      if (Math.hypot(vx, vy) < 0.28) { flying = false; vx = 0; vy = 0; savePosition(); }
    }
    if (springing) {
      vx = (vx + (0 - x) * 0.045 * dt) * Math.pow(0.82, dt);
      vy = (vy + (0 - y) * 0.045 * dt) * Math.pow(0.82, dt);
      x += vx * dt;
      y += vy * dt;
      if (Math.abs(x) < 0.4 && Math.abs(y) < 0.4 && Math.abs(vx) < 0.25 && Math.abs(vy) < 0.25) {
        x = 0; y = 0; vx = 0; vy = 0; springing = false; savePosition();
      }
    }
    squash *= Math.pow(0.86, dt);
    lastFloatX = dragging ? 0 : Math.sin(now / 900) * 2.2;
    lastFloatY = dragging ? 0 : Math.sin(now / 720 + 1) * 3;
    const speed = dragging ? Math.hypot(pointerVx, pointerVy) : Math.hypot(vx, vy);
    const tilt = clamp((dragging ? pointerVx : vx) * 0.28, -7, 7) + (dragging ? 0 : Math.sin(now / 1100) * 0.35);
    const stretch = Math.min(0.11, speed * 0.0035 + squash * 0.06);
    profile.style.transform = 'translate3d(' + (x + lastFloatX).toFixed(2) + 'px,' + (y + lastFloatY).toFixed(2) + 'px,0) rotate(' + tilt.toFixed(2) + 'deg) scale(' + (1 + stretch).toFixed(3) + ',' + (1 - stretch * 0.72).toFixed(3) + ')';
  }
  requestAnimationFrame(tick);
})();

/* volume-persistence */
(function () {
  const input = document.getElementById('volume');
  if (!input) return;
  const storageKey = 'yandexVibeVolume';
  function saveVolume() {
    try { localStorage.setItem(storageKey, String(input.value)); } catch (error) {}
  }
  function restoreVolume() {
    let raw = null;
    try { raw = localStorage.getItem(storageKey); } catch (error) {}
    if (raw === null) return;
    const saved = Number(raw);
    if (!Number.isFinite(saved)) return;
    const value = Math.min(100, Math.max(0, Math.round(saved)));
    input.value = String(value);
    input.style.setProperty('--fill', value + '%');
    currentVolume = value / 100;
    applyVolume();
  }
  restoreVolume();
  input.addEventListener('input', saveVolume);
  input.addEventListener('change', saveVolume);
  window.addEventListener('beforeunload', saveVolume);
  if (typeof audio !== 'undefined' && audio && audio.addEventListener) audio.addEventListener('play', restoreVolume);
})();

/* plugin-system-js */
(function () {
  const modal = document.querySelector('.settings-modal');
  if (!modal || !window.desktopAPI || !window.desktopAPI.listPlugins) return;
  const panel = document.createElement('section');
  panel.className = 'plugins-settings-panel';
  panel.hidden = true;
  panel.innerHTML = '<div class="plugins-head"><div><h3>Плагины</h3><p>Плагины пишутся на JavaScript и CSS. Архив ZIP или YVPLUGIN должен содержать plugin.json, главный файл index.js и при желании style.css, иконку и ресурсы.</p></div></div>' +
    '<div class="plugin-dropzone" tabindex="0" role="button" aria-label="Установить плагин из архива"><strong>Перетащите архив плагина сюда</strong><span>или нажмите, чтобы выбрать ZIP или YVPLUGIN</span><small>Устанавливайте только плагины из источников, которым доверяете. JavaScript плагина может менять интерфейс и управлять плеером.</small></div>' +
    '<input class="plugin-file-input" type="file" accept=".zip,.yvplugin,application/zip" multiple hidden>' +
    '<div class="plugins-actions"><button type="button" class="ghost plugin-choose">Выбрать архив</button><button type="button" class="ghost plugin-open-folder">Папка плагинов</button><button type="button" class="ghost plugin-refresh">Обновить список</button></div>' +
    '<p class="plugins-status" aria-live="polite"></p><div class="plugins-list"></div>';
  const nav = document.createElement('nav');
  nav.className = 'settings-sections-nav';
  nav.setAttribute('aria-label', 'Разделы настроек');
  nav.innerHTML = '<button type="button" class="active" data-settings-section="main">Основные</button><button type="button" data-settings-section="plugins">Плагины</button>';
  modal.appendChild(panel);
  modal.appendChild(nav);
  const dropzone = panel.querySelector('.plugin-dropzone');
  const fileInput = panel.querySelector('.plugin-file-input');
  const listEl = panel.querySelector('.plugins-list');
  const statusEl = panel.querySelector('.plugins-status');
  let plugins = [];
  let pluginSecuritySettings = { checkEnabled: true, disableCheck: false };
  const securityBox = document.createElement('section');
  securityBox.className = 'plugin-security-settings';
  securityBox.innerHTML = '<div class="plugin-security-settings-head"><span class="plugin-security-shield" aria-hidden="true">⛨</span><span><strong>Детект опасных плагинов</strong><small>YandexVibe разбирает код каждого плагина перед включением. Доверенные плагины вносят разработчики по точному хэшу содержимого, а недоверенные при включённой проверке не запускаются.</small></span></div>' +
    '<label class="plugin-security-disable"><span><strong>Отключить проверку плагинов</strong><small>После отключения можно будет включать недоверенные и опасные плагины. Ответственность за такой запуск полностью на вас.</small></span><input type="checkbox"></label>' +
    '<p class="plugin-security-state" aria-live="polite"></p>';
  panel.insertBefore(securityBox, dropzone);
  const securityToggle = securityBox.querySelector('input');
  const securityState = securityBox.querySelector('.plugin-security-state');
  const securityOverlay = document.createElement('div');
  securityOverlay.className = 'plugin-security-overlay';
  securityOverlay.hidden = true;
  securityOverlay.innerHTML = '<section class="plugin-security-dialog" role="dialog" aria-modal="true" aria-labelledby="pluginSecurityTitle"><span class="plugin-security-dialog-icon" aria-hidden="true">!</span><h3 id="pluginSecurityTitle"></h3><p class="plugin-security-dialog-summary"></p><div class="plugin-security-reasons"></div><p class="plugin-security-dialog-note"></p><button type="button" class="plugin-security-close">Понятно</button></section>';
  document.body.appendChild(securityOverlay);
  const securityClose = securityOverlay.querySelector('.plugin-security-close');
  function closePluginSecurityDialog() { securityOverlay.hidden = true; }
  securityClose.addEventListener('click', closePluginSecurityDialog);
  securityOverlay.addEventListener('click', function (event) { if (event.target === securityOverlay) closePluginSecurityDialog(); });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && !securityOverlay.hidden) closePluginSecurityDialog(); });
  function renderSecuritySettings() {
    const disabled = Boolean(pluginSecuritySettings && pluginSecuritySettings.disableCheck);
    const trusted = pluginSecuritySettings && pluginSecuritySettings.trusted ? pluginSecuritySettings.trusted : null;
    const source = trusted && trusted.source === 'remote' ? 'GitHub' : trusted && trusted.source === 'cache' ? 'локальный кэш' : 'встроенный список';
    const trustedText = trusted ? ' Доверенный список обновляется динамически, ревизия ' + trusted.revision + ', плагинов ' + trusted.count + ', источник ' + source + '.' : '';
    securityToggle.checked = disabled;
    securityBox.classList.toggle('is-disabled', disabled);
    securityState.textContent = (disabled ? 'Проверка отключена. Недоверенные и опасные плагины можно включать вручную.' : 'Проверка включена. Запустятся только доверенные плагины YandexVibe.') + trustedText;
  }
  async function refreshSecuritySettings() {
    if (window.desktopAPI && window.desktopAPI.getPluginSecuritySettings) {
      try { pluginSecuritySettings = await window.desktopAPI.getPluginSecuritySettings(); } catch (error) {}
    }
    renderSecuritySettings();
  }
  securityToggle.addEventListener('change', async function () {
    securityToggle.disabled = true;
    try {
      pluginSecuritySettings = await window.desktopAPI.setPluginSecurityCheckDisabled(securityToggle.checked);
      renderSecuritySettings();
      await refreshPlugins(true);
      setStatus(pluginSecuritySettings.disableCheck ? 'Проверка плагинов отключена. Недоверенные плагины теперь можно включать вручную.' : 'Проверка плагинов включена. Недоверенные плагины выгружены и заблокированы.');
    } catch (error) {
      securityToggle.checked = !securityToggle.checked;
      setStatus('Не удалось изменить настройку проверки плагинов.', true);
    } finally {
      securityToggle.disabled = false;
    }
  });
  function pluginRiskLabel(security) {
    if (!security) return 'риск не определён';
    if (security.risk === 'dangerous') return 'опасный плагин';
    if (security.risk === 'suspicious') return 'подозрительный плагин';
    return 'явных опасных признаков нет';
  }
  function showPluginSecurityDialog(plugin) {
    const security = plugin.security || {};
    const findings = Array.isArray(security.findings) ? security.findings : [];
    const reasons = Array.isArray(security.blockReasons) ? security.blockReasons : [];
    securityOverlay.querySelector('h3').textContent = plugin.blocked ? 'Плагин не включён' : 'Проверка плагина';
    securityOverlay.querySelector('.plugin-security-dialog-summary').textContent = plugin.name + ' · ' + (security.trusted ? 'доверенный плагин' : 'недоверенный плагин') + ' · ' + pluginRiskLabel(security) + ' · риск ' + (Number(security.score) || 0) + '/100';
    const list = securityOverlay.querySelector('.plugin-security-reasons');
    list.innerHTML = '';
    reasons.forEach(function (reason) {
      const item = document.createElement('p');
      item.className = 'plugin-security-block-reason';
      item.textContent = reason;
      list.appendChild(item);
    });
    findings.slice(0, 8).forEach(function (finding) {
      const item = document.createElement('article');
      item.className = 'plugin-security-finding is-' + (finding.severity || 'low');
      const title = document.createElement('strong');
      title.textContent = finding.title || 'Подозрительный признак';
      const detail = document.createElement('small');
      detail.textContent = (finding.detail || '') + (finding.file ? ' Файл ' + finding.file + (finding.line ? ', строка ' + finding.line : '') + '.' : '');
      item.appendChild(title);
      item.appendChild(detail);
      list.appendChild(item);
    });
    if (!findings.length) {
      const clean = document.createElement('p');
      clean.className = 'plugin-security-clean';
      clean.textContent = security.trusted ? 'Хэш плагина совпал с доверенным списком YandexVibe.' : 'Статический анализ не нашёл явных стиллеров, кражи токена или других опасных признаков. Плагин всё равно остаётся недоверенным, потому что его нет в списке разработчиков.';
      list.appendChild(clean);
    }
    securityOverlay.querySelector('.plugin-security-dialog-note').textContent = plugin.blocked ? 'В этой плашке проверку отключить нельзя. Если вы осознанно хотите запускать недоверенные плагины, включите тумблер «Отключить проверку плагинов» в настройках плагинов.' : 'Статический анализ показывает признаки риска и не может гарантировать, что любой код полностью безопасен.';
    securityOverlay.hidden = false;
    securityClose.focus();
  }

  const runtimes = new Map();
  let lastTrackKey = '';
  function setStatus(message, isError) {
    statusEl.textContent = message || '';
    statusEl.classList.toggle('is-error', Boolean(isError));
  }
  function selectSection(name) {
    if (name !== 'main' && name !== 'plugins') return;
    modal.classList.toggle('settings-tab-plugins', name === 'plugins');
    panel.hidden = name !== 'plugins';
    nav.querySelectorAll('button').forEach(function (button) { button.classList.toggle('active', button.dataset.settingsSection === name); });
    modal.scrollTop = 0;
    if (name === 'plugins') refreshPlugins(true);
  }
  nav.addEventListener('click', function (event) {
    const button = event.target.closest('button[data-settings-section]');
    if (button) selectSection(button.dataset.settingsSection);
  });
  function currentTrack() {
    try { return queue && queue[current] ? queue[current] : null; } catch (error) { return null; }
  }
  function playerState() {
    const track = currentTrack();
    return {
      track: track ? { id: track.id, title: track.title, artist: track.artist, album: track.album || '', duration: track.duration || audio.duration || 0, cover: track.cover || '' } : null,
      playing: Boolean(playing && !audio.paused && !audio.ended),
      currentTime: audio.currentTime || 0,
      duration: audio.duration || (track && track.duration) || 0,
      volume: currentVolume,
      theme: document.body.dataset.theme || ''
    };
  }
  function emit(name, payload) {
    runtimes.forEach(function (runtime) {
      const listeners = runtime.listeners[name];
      if (!listeners) return;
      Array.from(listeners).forEach(function (callback) {
        try { callback(payload); } catch (error) { console.error('Plugin event error', runtime.plugin.id, name, error); }
      });
    });
  }
  audio.addEventListener('play', function () { emit('play', playerState()); });
  audio.addEventListener('pause', function () { emit('pause', playerState()); });
  audio.addEventListener('timeupdate', function () { emit('timeupdate', playerState()); });
  audio.addEventListener('volumechange', function () { emit('volumechange', playerState()); });
  new MutationObserver(function () { emit('themechange', playerState()); }).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  setInterval(function () {
    const track = currentTrack();
    const key = track ? String(track.id || '') + '|' + String(track.title || '') + '|' + String(track.artist || '') : '';
    if (key !== lastTrackKey) {
      lastTrackKey = key;
      if (key) emit('trackchange', playerState());
    }
  }, 500);
  function unloadPlugin(id) {
    const runtime = runtimes.get(id);
    if (!runtime) return;
    try {
      if (typeof runtime.cleanup === 'function') runtime.cleanup();
      else if (runtime.cleanup && typeof runtime.cleanup.deactivate === 'function') runtime.cleanup.deactivate();
    } catch (error) { console.error('Plugin deactivate error', id, error); }
    runtime.styles.forEach(function (style) { style.remove(); });
    runtime.elements.forEach(function (element) { element.remove(); });
    document.querySelectorAll('[data-plugin-id="' + id + '"]').forEach(function (element) { element.remove(); });
    runtimes.delete(id);
  }
  function loadPlugin(plugin) {
    unloadPlugin(plugin.id);
    if (!plugin.enabled || plugin.error || plugin.blocked) return;
    const runtime = { plugin: plugin, listeners: {}, styles: [], elements: [], cleanup: null };
    runtimes.set(plugin.id, runtime);
    const api = {
      id: plugin.id,
      manifest: { id: plugin.id, name: plugin.name, version: plugin.version, description: plugin.description, author: plugin.author, capabilities: plugin.capabilities || [] },
      assets: plugin.assets || {},
      document: document,
      window: window,
      asset: function (name) { return (plugin.assets || {})[name] || ''; },
      addCSS: function (css) {
        const style = document.createElement('style');
        style.dataset.pluginId = plugin.id;
        style.textContent = String(css || '');
        document.head.appendChild(style);
        runtime.styles.push(style);
        return style;
      },
      mount: function (element, parent) {
        element.dataset.pluginId = plugin.id;
        (parent || document.body).appendChild(element);
        runtime.elements.push(element);
        return element;
      },
      on: function (name, callback) {
        if (!runtime.listeners[name]) runtime.listeners[name] = new Set();
        runtime.listeners[name].add(callback);
        return function () { runtime.listeners[name].delete(callback); };
      },
      emit: function (name, payload) { emit(name, payload); },
      settings: {
        get: function (key) {
          const settings = runtime.plugin.settings || {};
          return key ? settings[key] : Object.assign({}, settings);
        },
        set: async function (partial) {
          const merged = Object.assign({}, runtime.plugin.settings || {}, partial || {});
          const saved = await window.desktopAPI.savePluginSettings(plugin.id, merged);
          runtime.plugin.settings = saved.settings;
          const stored = plugins.find(function (item) { return item.id === plugin.id; });
          if (stored) stored.settings = saved.settings;
          emit('settingschange', { pluginId: plugin.id, settings: Object.assign({}, saved.settings) });
          return Object.assign({}, saved.settings);
        }
      },
      storage: {
        get: function (key) {
          try { const raw = localStorage.getItem('yandexVibePlugin:' + plugin.id + ':' + key); return raw === null ? null : JSON.parse(raw); } catch (error) { return null; }
        },
        set: function (key, value) { try { localStorage.setItem('yandexVibePlugin:' + plugin.id + ':' + key, JSON.stringify(value)); } catch (error) {} },
        remove: function (key) { try { localStorage.removeItem('yandexVibePlugin:' + plugin.id + ':' + key); } catch (error) {} }
      },
      player: {
        getState: playerState,
        play: function () { if (audio.paused) playBtn.click(); },
        pause: function () { if (!audio.paused) playBtn.click(); },
        toggle: function () { playBtn.click(); },
        next: function () { nextTrack(true); },
        previous: function () { if (queue.length) loadTrack(current - 1, true); },
        seek: function (seconds) { if (Number.isFinite(Number(seconds))) audio.currentTime = Math.max(0, Number(seconds)); },
        setVolume: function (value) {
          const volume = Math.min(1, Math.max(0, Number(value) || 0));
          const input = document.getElementById('volume');
          if (input) { input.value = String(Math.round(volume * 100)); input.dispatchEvent(new Event('input', { bubbles: true })); }
        }
      },
      ui: {
        status: function (message) { if (accountStatus) accountStatus.textContent = String(message || ''); },
        toast: function (message) {
          const toast = document.createElement('div');
          toast.className = 'plugin-toast';
          toast.textContent = String(message || '');
          api.mount(toast);
          setTimeout(function () { toast.remove(); }, 3600);
          return toast;
        }
      }
    };
    runtime.api = api;
    if (plugin.css) api.addCSS(plugin.css);
    if (!plugin.code) return;
    try {
      const moduleObject = { exports: {} };
      const factory = new Function('api', 'plugin', 'module', 'exports', plugin.code + '\n;return module.exports;');
      const exported = factory(api, { id: plugin.id, name: plugin.name, version: plugin.version, settings: Object.assign({}, plugin.settings || {}), assets: plugin.assets || {} }, moduleObject, moduleObject.exports);
      let result = null;
      if (typeof exported === 'function') result = exported(api);
      else if (exported && typeof exported.activate === 'function') result = exported.activate(api);
      if (result && typeof result.then === 'function') {
        result.then(function (resolved) { runtime.cleanup = resolved || exported; }).catch(function (error) {
          console.error('Plugin activate error', plugin.id, error);
          setStatus('Плагин ' + plugin.name + ' сообщил об ошибке при запуске.', true);
        });
      } else runtime.cleanup = result || exported;
      emit('ready', playerState());
    } catch (error) {
      console.error('Plugin load error', plugin.id, error);
      setStatus('Не удалось запустить плагин ' + plugin.name + '.', true);
    }
  }
  function renderPluginSettings(plugin, container) {
    const schema = plugin.settingsSchema || [];
    if (!schema.length) return;
    const wrap = document.createElement('div');
    wrap.className = 'plugin-settings';
    schema.forEach(function (definition) {
      const row = document.createElement('label');
      row.className = 'plugin-setting';
      const text = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = definition.label;
      text.appendChild(title);
      if (definition.description) {
        const description = document.createElement('small');
        description.textContent = definition.description;
        text.appendChild(description);
      }
      row.appendChild(text);
      let input;
      const value = plugin.settings ? plugin.settings[definition.key] : definition.default;
      if (definition.type === 'select') {
        input = document.createElement('select');
        (definition.options || []).forEach(function (option) {
          const element = document.createElement('option');
          element.value = option.value;
          element.textContent = option.label;
          input.appendChild(element);
        });
        input.value = String(value);
      } else {
        input = document.createElement('input');
        input.type = definition.type === 'boolean' ? 'checkbox' : definition.type;
        if (definition.type === 'boolean') input.checked = Boolean(value);
        else input.value = String(value);
        if (definition.type === 'number' || definition.type === 'range') {
          input.min = String(definition.min);
          input.max = String(definition.max);
          input.step = String(definition.step);
        }
      }
      input.addEventListener('change', async function () {
        const nextValue = definition.type === 'boolean' ? input.checked : (definition.type === 'number' || definition.type === 'range' ? Number(input.value) : input.value);
        const merged = Object.assign({}, plugin.settings || {});
        merged[definition.key] = nextValue;
        try {
          const saved = await window.desktopAPI.savePluginSettings(plugin.id, merged);
          plugin.settings = saved.settings;
          const runtime = runtimes.get(plugin.id);
          if (runtime) runtime.plugin.settings = saved.settings;
          emit('settingschange', { pluginId: plugin.id, settings: Object.assign({}, saved.settings) });
          setStatus('Настройки плагина ' + plugin.name + ' сохранены.');
        } catch (error) { setStatus('Не удалось сохранить настройки плагина.', true); }
      });
      row.appendChild(input);
      wrap.appendChild(row);
    });
    container.appendChild(wrap);
  }
  function renderList() {
    listEl.innerHTML = '';
    if (!plugins.length) {
      const empty = document.createElement('div');
      empty.className = 'plugins-empty';
      empty.textContent = 'Плагины пока не установлены.';
      listEl.appendChild(empty);
      return;
    }
    plugins.forEach(function (plugin) {
      const card = document.createElement('article');
      card.className = 'plugin-card';
      const head = document.createElement('div');
      head.className = 'plugin-card-head';
      const icon = document.createElement('span');
      icon.className = 'plugin-icon';
      if (plugin.iconDataUrl) {
        const image = document.createElement('img');
        image.src = plugin.iconDataUrl;
        image.alt = '';
        icon.appendChild(image);
      } else icon.textContent = (plugin.name || '?').slice(0, 1).toUpperCase();
      const meta = document.createElement('div');
      meta.className = 'plugin-meta';
      const title = document.createElement('strong');
      title.textContent = plugin.name;
      const subtitle = document.createElement('small');
      subtitle.textContent = [plugin.version ? 'версия ' + plugin.version : '', plugin.author].filter(Boolean).join(' · ');
      meta.appendChild(title);
      meta.appendChild(subtitle);
      if (plugin.description) {
        const description = document.createElement('p');
        description.textContent = plugin.description;
        meta.appendChild(description);
      }
      if (plugin.error) {
        const error = document.createElement('p');
        error.className = 'plugin-error';
        error.textContent = plugin.error;
        meta.appendChild(error);
      }
      if (plugin.security) {
        const securitySummary = document.createElement('div');
        securitySummary.className = 'plugin-security-summary is-' + (plugin.security.risk || 'safe') + (plugin.security.trusted ? ' is-trusted' : '');
        const securityBadge = document.createElement('strong');
        securityBadge.textContent = plugin.security.trusted ? 'Доверенный' : plugin.blocked ? 'Недоверенный · заблокирован' : 'Недоверенный';
        const securityRisk = document.createElement('span');
        securityRisk.textContent = pluginRiskLabel(plugin.security) + ' · риск ' + (Number(plugin.security.score) || 0) + '/100';
        const securityDetails = document.createElement('button');
        securityDetails.type = 'button';
        securityDetails.className = 'plugin-security-details';
        securityDetails.textContent = plugin.blocked ? 'Почему заблокирован?' : 'Результат проверки';
        securityDetails.addEventListener('click', function () { showPluginSecurityDialog(plugin); });
        securitySummary.appendChild(securityBadge);
        securitySummary.appendChild(securityRisk);
        securitySummary.appendChild(securityDetails);
        meta.appendChild(securitySummary);
      }
      const toggleLabel = document.createElement('label');
      toggleLabel.className = 'plugin-toggle';
      toggleLabel.title = plugin.enabled ? 'Выключить плагин' : 'Включить плагин';
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = Boolean(plugin.enabled);
      toggle.disabled = Boolean(plugin.error);
      toggle.addEventListener('change', async function () {
        if (toggle.checked && plugin.blocked) {
          toggle.checked = false;
          showPluginSecurityDialog(plugin);
          setStatus('Плагин ' + plugin.name + ' заблокирован проверкой безопасности.', true);
          return;
        }
        toggle.disabled = true;
        try {
          const updated = await window.desktopAPI.setPluginEnabled(plugin.id, toggle.checked);
          plugins = plugins.map(function (item) { return item.id === plugin.id ? updated : item; });
          loadPlugin(updated);
          renderList();
          setStatus(updated.enabled ? 'Плагин ' + updated.name + ' включён.' : 'Плагин ' + updated.name + ' выключен.');
        } catch (error) {
          toggle.checked = !toggle.checked;
          toggle.disabled = false;
          setStatus('Не удалось изменить состояние плагина.', true);
        }
      });
      toggleLabel.appendChild(toggle);
      head.appendChild(icon);
      head.appendChild(meta);
      head.appendChild(toggleLabel);
      card.appendChild(head);
      renderPluginSettings(plugin, card);
      const actions = document.createElement('div');
      actions.className = 'plugin-card-actions';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost plugin-remove';
      remove.textContent = 'Удалить';
      remove.addEventListener('click', async function () {
        if (!window.confirm('Удалить плагин ' + plugin.name + '?')) return;
        try {
          unloadPlugin(plugin.id);
          await window.desktopAPI.removePlugin(plugin.id);
          plugins = plugins.filter(function (item) { return item.id !== plugin.id; });
          renderList();
          setStatus('Плагин ' + plugin.name + ' удалён.');
        } catch (error) { setStatus('Не удалось удалить плагин.', true); }
      });
      actions.appendChild(remove);
      card.appendChild(actions);
      listEl.appendChild(card);
    });
  }
  async function refreshPlugins(loadAll) {
    try {
      await refreshSecuritySettings();
      plugins = await window.desktopAPI.listPlugins();
      renderList();
      if (loadAll) {
        Array.from(runtimes.keys()).forEach(function (id) {
          if (!plugins.some(function (plugin) { return plugin.id === id; })) unloadPlugin(id);
        });
        plugins.forEach(function (plugin) {
          if (!plugin.enabled || plugin.error || plugin.blocked) unloadPlugin(plugin.id);
          else if (!runtimes.has(plugin.id)) loadPlugin(plugin);
        });
      }
      if (!statusEl.textContent) setStatus(plugins.length ? 'Установлено плагинов: ' + plugins.length + '.' : '');
    } catch (error) { setStatus('Не удалось загрузить список плагинов.', true); }
  }
  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 32768;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
  }
  async function installFile(file) {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.zip') && !lower.endsWith('.yvplugin')) throw new Error('Нужен архив ZIP или YVPLUGIN.');
    if (file.size > 30 * 1024 * 1024) throw new Error('Архив плагина слишком большой.');
    setStatus('Устанавливаю ' + file.name + '…');
    const installed = await window.desktopAPI.installPlugin({ name: file.name, dataBase64: arrayBufferToBase64(await file.arrayBuffer()) });
    plugins = await window.desktopAPI.listPlugins();
    renderList();
    const current = plugins.find(function (plugin) { return plugin.id === installed.id; }) || installed;
    loadPlugin(current);
    if (current.blocked) {
      setStatus('Плагин ' + current.name + ' установлен, но проверка безопасности не дала его включить.', true);
      showPluginSecurityDialog(current);
    } else {
      setStatus(current.enabled ? 'Плагин ' + current.name + ' установлен и включён.' : 'Плагин ' + current.name + ' установлен и пока выключен.');
    }
  }
  async function installFiles(files) {
    for (const file of Array.from(files || [])) {
      try { await installFile(file); }
      catch (error) { setStatus(error && error.message ? error.message : 'Не удалось установить плагин.', true); }
    }
  }
  dropzone.addEventListener('click', function () { fileInput.click(); });
  dropzone.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fileInput.click(); }
  });
  panel.querySelector('.plugin-choose').addEventListener('click', function () { fileInput.click(); });
  fileInput.addEventListener('change', function () { installFiles(fileInput.files); fileInput.value = ''; });
  ['dragenter', 'dragover'].forEach(function (name) {
    dropzone.addEventListener(name, function (event) { event.preventDefault(); dropzone.classList.add('is-dragover'); });
  });
  ['dragleave', 'drop'].forEach(function (name) {
    dropzone.addEventListener(name, function (event) { event.preventDefault(); dropzone.classList.remove('is-dragover'); });
  });
  dropzone.addEventListener('drop', function (event) { installFiles(event.dataTransfer.files); });
  panel.querySelector('.plugin-open-folder').addEventListener('click', async function () {
    try { await window.desktopAPI.openPluginsFolder(); }
    catch (error) { setStatus('Не удалось открыть папку плагинов.', true); }
  });
  panel.querySelector('.plugin-refresh').addEventListener('click', function () { setStatus(''); refreshPlugins(true); });
  refreshPlugins(true);
})();

/* lyrics-window-js */
(function () {
  const toggle = document.getElementById('lyricsWindowToggle');
  if (!toggle) return;
  const storageKey = 'yandexVibeLyricsWindow';
  let enabled = false;
  try { enabled = localStorage.getItem(storageKey) === 'true'; } catch (error) {}
  toggle.checked = enabled;
  const win = document.createElement('section');
  win.className = 'lyrics-window';
  win.hidden = true;
  win.title = 'Открыть текст песни';
  win.innerHTML = '<div class="lyrics-window-lines"></div>';
  document.body.appendChild(win);
  const linesEl = win.querySelector('.lyrics-window-lines');
  const lineEls = new Map();
  let renderedIndex = -999;
  let renderedKey = '';
  let requestedKey = '';
  let placeholderKey = '';
  function currentTrack() {
    try { return queue && queue[current] ? queue[current] : null; } catch (error) { return null; }
  }
  function trackKey(track) { return track ? String(track.id || track.fullId || track.title || '') : ''; }
  function ensureLyrics() {
    if (!enabled || authRequired) return;
    const track = currentTrack();
    if (!track) return;
    const key = trackKey(track);
    if (key && key !== requestedKey) {
      requestedKey = key;
      renderedIndex = -999;
      renderedKey = '';
      placeholderKey = '';
      clearLines();
      loadLyrics(track);
    }
  }
  function clearLines() {
    lineEls.forEach(function (element) { element.remove(); });
    lineEls.clear();
    linesEl.innerHTML = '';
  }
  function wordsOf(line) {
    return line.words && line.words.length ? line.words : [{ text: line.text, start: line.start, end: line.end || line.start + 3 }];
  }
  function createLine(index, line) {
    const element = document.createElement('div');
    element.className = 'lyrics-window-line';
    element.dataset.index = String(index);
    wordsOf(line).forEach(function (word) {
      const span = document.createElement('span');
      span.className = 'lyrics-window-word';
      span.textContent = word.text;
      element.appendChild(span);
    });
    return element;
  }
  function offsetStyle(offset) {
    const table = {
      '-3': { y: -122, scale: 0.58, opacity: 0, blur: 8 },
      '-2': { y: -92, scale: 0.64, opacity: 0, blur: 6 },
      '-1': { y: -49, scale: 0.74, opacity: 0.36, blur: 2.4 },
      '0': { y: 0, scale: 1, opacity: 1, blur: 0 },
      '1': { y: 49, scale: 0.74, opacity: 0.36, blur: 2.4 },
      '2': { y: 92, scale: 0.64, opacity: 0, blur: 6 },
      '3': { y: 122, scale: 0.58, opacity: 0, blur: 8 }
    };
    return table[String(offset)] || table['0'];
  }
  function applyOffset(element, offset) {
    const style = offsetStyle(offset);
    element.dataset.offset = String(offset);
    element.style.transform = 'translateY(calc(-50% + ' + style.y + 'px)) scale(' + style.scale + ')';
    element.style.opacity = String(style.opacity);
    element.style.filter = 'blur(' + style.blur + 'px)';
    element.style.zIndex = String(10 - Math.abs(offset));
    if (offset !== 0) {
      const fill = offset < 0 ? '100%' : '0%';
      Array.from(element.children).forEach(function (wordEl) {
        wordEl.style.setProperty('--fill', fill);
        wordEl.classList.remove('is-active');
        wordEl.classList.toggle('is-sung', offset < 0);
      });
    }
  }
  function renderLines(index, direction) {
    Array.from(lineEls.entries()).forEach(function (entry) {
      const lineIndex = entry[0];
      const element = entry[1];
      const offset = lineIndex - index;
      if (offset < -2 || offset > 2) {
        lineEls.delete(lineIndex);
        applyOffset(element, offset < 0 ? -3 : 3);
        setTimeout(function () { element.remove(); }, 720);
      }
    });
    for (let offset = -2; offset <= 2; offset++) {
      const lineIndex = index + offset;
      const line = karaokeLines[lineIndex];
      if (!line) continue;
      let element = lineEls.get(lineIndex);
      if (!element) {
        element = createLine(lineIndex, line);
        lineEls.set(lineIndex, element);
        linesEl.appendChild(element);
        if (direction === 0) {
          applyOffset(element, offset);
        } else {
          element.style.transition = 'none';
          applyOffset(element, direction > 0 ? 3 : -3);
          void element.offsetWidth;
          element.style.transition = '';
          const target = element;
          const targetOffset = offset;
          requestAnimationFrame(function () { applyOffset(target, targetOffset); });
        }
      } else if (element.dataset.offset !== String(offset)) {
        applyOffset(element, offset);
      }
    }
  }
  function renderPlaceholder(message) {
    const key = requestedKey + '|' + message;
    if (placeholderKey === key) return;
    placeholderKey = key;
    renderedIndex = -999;
    renderedKey = '';
    clearLines();
    const element = document.createElement('div');
    element.className = 'lyrics-window-placeholder';
    element.textContent = message;
    linesEl.appendChild(element);
  }
  function update() {
    requestAnimationFrame(update);
    const track = currentTrack();
    win.hidden = !enabled || authRequired || !track;
    if (win.hidden) return;
    ensureLyrics();
    if (!karaokeLines.length) {
      const source = document.getElementById('karaokeSource');
      const loading = source && source.textContent.indexOf('Загружаю') !== -1;
      renderPlaceholder(loading ? 'Загружаю текст…' : 'Текст этого трека недоступен');
      return;
    }
    if (placeholderKey) { placeholderKey = ''; clearLines(); }
    const time = lyricsSyncTime();
    let index = 0;
    karaokeLines.forEach(function (line, lineIndex) { if (time >= line.start) index = lineIndex; });
    const key = requestedKey + '|' + karaokeLines.length;
    if (index !== renderedIndex || key !== renderedKey) {
      let direction = 0;
      if (key === renderedKey && renderedIndex >= 0 && Math.abs(index - renderedIndex) === 1) direction = index > renderedIndex ? 1 : -1;
      if (key !== renderedKey || (renderedIndex >= 0 && Math.abs(index - renderedIndex) > 1)) clearLines();
      renderedIndex = index;
      renderedKey = key;
      renderLines(index, direction);
    }
    const line = karaokeLines[index];
    const element = lineEls.get(index);
    if (!line || !element) return;
    const words = wordsOf(line);
    Array.from(element.children).forEach(function (wordEl, wordIndex) {
      const word = words[wordIndex];
      if (!word) return;
      let fill = 0;
      if (time >= word.end) fill = 100;
      else if (time > word.start) fill = (time - word.start) / Math.max(0.08, word.end - word.start) * 100;
      wordEl.style.setProperty('--fill', fill.toFixed(2) + '%');
      wordEl.classList.toggle('is-sung', time >= word.end);
      wordEl.classList.toggle('is-active', time >= word.start && time < word.end);
    });
  }
  toggle.addEventListener('change', function () {
    enabled = Boolean(toggle.checked);
    try { localStorage.setItem(storageKey, String(enabled)); } catch (error) {}
    if (enabled) requestedKey = '';
  });
  win.addEventListener('click', function () { openLyrics(); });
  requestAnimationFrame(update);
})();

/* vibe-ocean 1.2.0 */
let oceanLastRecord = { id: '', at: 0 };
const OCEAN_PRESETS = {
  calm: { label: 'Тихий прилив', scShare: 30, novelty: 55, energy: 25, fame: 55, remix: 25, mood: 'calm', diversity: 'favorite', queries: ['lofi', 'ambient chill', 'indie acoustic'], reaction: 'Вайбик убавил волны и оставил тёплый свет' },
  flow: { label: 'Ровный поток', scShare: 50, novelty: 65, energy: 55, fame: 60, remix: 40, mood: 'all', diversity: 'favorite', queries: ['indie electronic', 'hip hop', 'electronic'], reaction: 'Вайбик держит ровный курс по вашему вкусу' },
  storm: { label: 'Шторм', scShare: 65, novelty: 70, energy: 92, fame: 50, remix: 70, mood: 'active', diversity: 'discover', queries: ['phonk', 'drum and bass', 'hard electronic'], reaction: 'Вайбик поднял шторм и держит темп' },
  night: { label: 'Ночной океан', scShare: 40, novelty: 62, energy: 38, fame: 45, remix: 35, mood: 'sad', diversity: 'favorite', queries: ['night drive', 'synthwave', 'lofi night'], reaction: 'Вайбик включил ночную воду и далёкие огни' },
  discover: { label: 'Открытая вода', scShare: 60, novelty: 88, energy: 65, fame: 30, remix: 55, mood: 'all', diversity: 'discover', queries: ['underground electronic', 'hyperpop', 'indie underground'], reaction: 'Вайбик ушёл в открытую воду за новыми треками' }
};
let oceanPreset = localStorage.getItem('oceanPreset') || 'flow';
if (!OCEAN_PRESETS[oceanPreset]) oceanPreset = 'flow';
let oceanSettings = null;
try { oceanSettings = JSON.parse(localStorage.getItem('oceanSettings') || 'null'); } catch (error) {}
if (!oceanSettings) oceanSettings = Object.assign({ likeInfluence: 75, language: 'auto', explicit: 'auto', skipKnown: Boolean(appSettings.waveSkipKnown) }, OCEAN_PRESETS[oceanPreset]);
if (typeof oceanSettings.skipKnown !== 'boolean') oceanSettings.skipKnown = Boolean(appSettings.waveSkipKnown);
let oceanProfile = { tracks: {}, artists: {}, genres: {}, sources: {}, disliked: [], skipStreak: [] };
try { Object.assign(oceanProfile, JSON.parse(localStorage.getItem('oceanProfile') || '{}')); } catch (error) {}
if (!Array.isArray(oceanProfile.disliked)) oceanProfile.disliked = [];
if (!Array.isArray(oceanProfile.skipStreak)) oceanProfile.skipStreak = [];
function oceanSave() { try { localStorage.setItem('oceanSettings', JSON.stringify(oceanSettings)); localStorage.setItem('oceanPreset', oceanPreset); localStorage.setItem('oceanProfile', JSON.stringify(oceanProfile)); } catch (error) {} }
function oceanNorm(value) { return String(value || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9 ]/gi, ' ').replace(/ +/g, ' ').trim(); }
function oceanArtist(track) { return oceanNorm(String(track && track.artist || '').split(',')[0]); }
function oceanKey(track) { const raw = oceanNorm(track.title); const remix = /remix|ремикс|slowed|sped up|bootleg/.test(raw) ? ' remix' : ''; const title = raw.replace(/ feat .*$/, '').replace(/ ft .*$/, '').replace(/ official.*$/, '').replace(/ audio$/, '').replace(/ lyrics$/, '').replace(/ remix.*$/, ''); return oceanArtist(track) + '|' + title + remix; }
function oceanGenre(track) { if (!track || track.source !== 'soundcloud') return ''; return oceanNorm(track.genre || track.tagList || track.tag || '').split(' ').slice(0, 2).join(' '); }
function oceanBump(map, key, amount) { if (!key) return; map[key] = Math.max(-12, Math.min(12, (Number(map[key]) || 0) + amount)); }
function oceanLikedArtists() { const out = {}; likedTracks.forEach(function (t) { const a = oceanArtist(t); if (a) out[a] = (out[a] || 0) + 1; }); return out; }
function oceanInferredLanguage() { let ru = 0; let en = 0; likedTracks.slice(0, 200).forEach(function (t) { const s = String(t.title || '') + ' ' + String(t.artist || ''); if (/[а-яё]/i.test(s)) ru++; else if (/[a-z]/i.test(s)) en++; }); if (ru + en < 5) return 'any'; if (ru / (ru + en) > 0.68) return 'ru'; if (en / (ru + en) > 0.78) return 'en'; return 'any'; }
let oceanRestartTimer = 0;
let oceanLoadSeq = 0;
function oceanWantedLanguage() { return oceanSettings.language === 'auto' ? oceanInferredLanguage() : (oceanSettings.language || 'any'); }
function oceanLanguageStrict() { return Boolean(oceanSettings.language && oceanSettings.language !== 'auto' && oceanSettings.language !== 'any'); }
function oceanTrackLanguage(track) { return track && track.actualLanguage ? track.actualLanguage : detectWaveTrackLanguage(null, track); }
function oceanLanguageOk(track) { const wanted = oceanWantedLanguage(); if (!wanted || wanted === 'any') return true; const detected = oceanTrackLanguage(track); if (oceanLanguageStrict()) return detected === wanted; return detected === wanted || detected === 'unknown'; }
let oceanKnownIdsCache = new Set();
let oceanKnownKeysCache = new Set();
function oceanRememberKnownId(set, value) {
  if (value === null || value === undefined || value === '') return;
  const text = String(value);
  if (text === 'sc') return;
  set.add(text);
  if (text.indexOf('sc:') !== 0) set.add(text.split(':')[0]);
}
function oceanRefreshKnownCache(extraIds) {
  const ids = new Set();
  const keys = new Set();
  playedTrackIds.forEach(function (id) { oceanRememberKnownId(ids, id); });
  waveHistoryIds.forEach(function (id) { oceanRememberKnownId(ids, id); });
  likedIds.forEach(function (id) { oceanRememberKnownId(ids, id); });
  waveLibraryKnownIds.forEach(function (id) { oceanRememberKnownId(ids, id); });
  if (extraIds) extraIds.forEach(function (id) { oceanRememberKnownId(ids, id); });
  likedTracks.forEach(function (track) {
    if (!track) return;
    oceanRememberKnownId(ids, track.id);
    oceanRememberKnownId(ids, track.rawId);
    oceanRememberKnownId(ids, track.fullId);
    const key = oceanKey(track);
    if (key && key !== '|') keys.add(key);
  });
  Object.keys(oceanProfile.tracks || {}).forEach(function (id) {
    oceanRememberKnownId(ids, id);
    const history = oceanProfile.tracks[id];
    if (history && history.key && history.key !== '|') keys.add(history.key);
  });
  ids.delete('sc');
  oceanKnownIdsCache = ids;
  oceanKnownKeysCache = keys;
  return ids;
}
function oceanIsKnownTrack(track) {
  if (!oceanSettings.skipKnown || !track) return false;
  if (!oceanKnownIdsCache.size && !oceanKnownKeysCache.size) oceanRefreshKnownCache();
  const ids = [];
  [track.id, track.rawId, track.fullId].forEach(function (value) {
    if (value === null || value === undefined || value === '') return;
    const text = String(value);
    ids.push(text);
    if (text.indexOf('sc:') !== 0) ids.push(text.split(':')[0]);
  });
  if (ids.some(function (id) { return oceanKnownIdsCache.has(id); })) return true;
  const key = oceanKey(track);
  return Boolean(key && key !== '|' && oceanKnownKeysCache.has(key));
}
function oceanSettingsSignature() { return JSON.stringify({ preset: oceanPreset, settings: oceanSettings, mood: appSettings.waveMood, diversity: appSettings.waveDiversity, language: appSettings.waveLanguage }); }
function oceanSyncToAppSettings() { if (!oceanSettings.mood) oceanSettings.mood = OCEAN_PRESETS[oceanPreset].mood; if (!oceanSettings.diversity) oceanSettings.diversity = OCEAN_PRESETS[oceanPreset].diversity; appSettings.waveMood = oceanSettings.mood; appSettings.waveDiversity = oceanSettings.diversity; appSettings.waveLanguage = oceanSettings.language === 'auto' ? 'any' : (oceanSettings.language || 'any'); appSettings.waveSkipKnown = Boolean(oceanSettings.skipKnown); try { localStorage.removeItem('waveSettingsApplied'); localStorage.removeItem('waveReserveTracks'); localStorage.removeItem('waveReserveSettings'); applyAppSettings(); } catch (error) {} oceanSave(); oceanSyncControls(); }
function restartOceanWithSettings(delay) { oceanSyncToAppSettings(); if (!oceanActive && !waveActive) { accountStatus.textContent = 'настройки Вайб-Океана применены'; return; } if (oceanRestartTimer) clearTimeout(oceanRestartTimer); accountStatus.textContent = 'перезапускаю Вайб-Океан с новыми настройками'; oceanRestartTimer = setTimeout(function () { oceanRestartTimer = 0; const result = loadWave(); if (result && result.catch) result.catch(function () {}); }, Math.max(0, Number(delay) || 0)); }
let oceanTasteCache = { sig: '', profile: null };
const oceanArtistCache = {};
function oceanArtistNames(track) { return String(track && track.artist || '').split(',').map(function (name) { return name.trim(); }).filter(Boolean); }
function oceanStyleFeatures(track) {
  const title = String(track && track.title || '');
  const names = oceanArtistNames(track);
  const primary = names[0] || '';
  return {
    lowercaseTitle: title && title === title.toLowerCase() ? 1 : 0,
    latinArtist: /[a-z]/i.test(primary) && !/[а-яё]/i.test(primary) ? 1 : 0,
    stylizedArtist: /[0-9]/.test(primary) || /[^a-zа-яё0-9 ]/i.test(primary) || (primary && primary === primary.toLowerCase() && /[a-z]/i.test(primary)) ? 1 : 0,
    cyrillicTitle: /[а-яё]/i.test(title) ? 1 : 0,
    shortTitle: title.split(' ').filter(Boolean).length <= 3 ? 1 : 0,
    speedRemix: /remix|ремикс|speed up|sped up|slowed/i.test(title) ? 1 : 0,
    duration: Number(track && track.duration) || 0
  };
}
function oceanTasteProfile() {
  let hash = likedTracks.length;
  likedTracks.forEach(function (t) { const id = String(t.id || ''); for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 1000000007; });
  const sig = likedTracks.length + '|' + hash;
  if (oceanTasteCache.sig === sig && oceanTasteCache.profile) return oceanTasteCache.profile;
  const artists = {};
  const totals = { lowercaseTitle: 0, latinArtist: 0, stylizedArtist: 0, cyrillicTitle: 0, shortTitle: 0, speedRemix: 0 };
  const durations = [];
  likedTracks.forEach(function (track, index) {
    const features = oceanStyleFeatures(track);
    Object.keys(totals).forEach(function (key) { totals[key] += features[key]; });
    if (features.duration > 20) durations.push(features.duration);
    const objects = Array.isArray(track.artists) && track.artists.length ? track.artists : oceanArtistNames(track).map(function (name) { return { name: name }; });
    objects.forEach(function (artist, pos) {
      const name = String(artist && artist.name || '').trim();
      const key = oceanNorm(name);
      if (!name || !key) return;
      if (!artists[key]) artists[key] = { name: name, key: key, id: artist.id || null, count: 0, weight: 0, langOk: 0, titles: [] };
      if (!artists[key].id && artist.id) artists[key].id = artist.id;
      artists[key].count++;
      artists[key].weight += 1.6 / (1 + index / 45) + (pos === 0 ? 0.5 : 0.25);
      if (oceanLanguageOk(track)) artists[key].langOk++;
      if (track.title && artists[key].titles.length < 2) artists[key].titles.push(String(track.title));
    });
  });
  durations.sort(function (a, b) { return a - b; });
  const count = Math.max(1, likedTracks.length);
  const profile = { artists: artists, features: {}, durationMedian: durations.length ? durations[Math.floor(durations.length / 2)] : 0, likedCount: likedTracks.length };
  Object.keys(totals).forEach(function (key) { profile.features[key] = totals[key] / count; });
  oceanTasteCache = { sig: sig, profile: profile };
  return profile;
}
function oceanTasteScore(track) {
  const profile = oceanTasteProfile();
  const features = oceanStyleFeatures(track);
  const weights = { lowercaseTitle: 1.1, stylizedArtist: 0.9, latinArtist: 0.7, cyrillicTitle: 0.7, shortTitle: 0.5, speedRemix: 0.5 };
  let style = 0;
  Object.keys(weights).forEach(function (key) { style += weights[key] * (1 - Math.abs(features[key] - (profile.features[key] || 0))); });
  if (features.duration > 20 && profile.durationMedian > 20) style += 0.6 * Math.exp(-Math.abs(Math.log(features.duration / profile.durationMedian)));
  let exactWeight = 0;
  const exactNames = [];
  oceanArtistNames(track).forEach(function (name) {
    const entry = profile.artists[oceanNorm(name)];
    if (entry) { exactWeight += entry.weight; exactNames.push(entry.name); }
  });
  let penalty = 0;
  oceanArtistNames(track).forEach(function (name) {
    const learned = Number(oceanProfile.artists[oceanNorm(name)]) || 0;
    if (learned < 0 && !profile.artists[oceanNorm(name)]) penalty += Math.min(3, Math.abs(learned) * 0.7);
  });
  const score = style + Math.min(11, exactWeight * 2.4) + (exactNames.length > 1 ? 1.2 : 0) - penalty;
  return { score: score, style: style, exactWeight: exactWeight, exactNames: exactNames };
}
function oceanTasteThreshold() {
  const novelty = Number(oceanSettings.novelty) || 50;
  const influence = Number(oceanSettings.likeInfluence) || 75;
  return Math.max(1.8, Math.min(5, 4.6 - novelty / 40 + (influence - 75) / 150));
}
function oceanWeightedSample(list, count, weightFn) {
  return list.map(function (item) { return { item: item, score: Math.max(0.05, weightFn(item)) * (0.45 + Math.random()) }; }).sort(function (a, b) { return b.score - a.score; }).slice(0, count).map(function (entry) { return entry.item; });
}
function oceanFindSimilar(data) {
  const found = [];
  const seen = new Set();
  function walk(value, depth) {
    if (!value || typeof value !== 'object' || depth > 5) return;
    if (Array.isArray(value)) { value.forEach(function (item) { walk(item, depth + 1); }); return; }
    Object.keys(value).forEach(function (key) {
      const child = value[key];
      if ((key === 'similarArtists' || key === 'similar_artists') && Array.isArray(child)) {
        child.forEach(function (artist) {
          const item = artist && artist.artist ? artist.artist : artist;
          if (item && item.id && item.name && !seen.has(String(item.id))) { seen.add(String(item.id)); found.push({ id: item.id, name: item.name }); }
        });
      } else walk(child, depth + 1);
    });
  }
  walk(data, 0);
  return found;
}
async function oceanFetchArtistTracks(artistId) {
  const key = 'tracks:' + artistId;
  if (oceanArtistCache[key]) return oceanArtistCache[key];
  let tracks = [];
  try {
    const data = await api('/artists/' + artistId + '/tracks?page=0&page-size=50');
    tracks = typeof collectArtistTracks === 'function' ? collectArtistTracks(data) : [];
  } catch (error) {}
  oceanArtistCache[key] = tracks || [];
  return oceanArtistCache[key];
}
async function oceanArtistPool() {
  const profile = oceanTasteProfile();
  if (profile.likedCount < 3) return { exact: [], similar: [] };
  let candidates = Object.keys(profile.artists).map(function (key) { return profile.artists[key]; });
  if (oceanLanguageStrict()) candidates = candidates.filter(function (artist) { return artist.langOk > 0; });
  candidates.sort(function (a, b) { return b.weight - a.weight; });
  const seeds = oceanWeightedSample(candidates.slice(0, 45), 10, function (artist) { return artist.weight; });
  await Promise.allSettled(seeds.map(async function (seed) {
    if (!seed.id && typeof resolveArtist === 'function') {
      const resolved = await resolveArtist({ name: seed.name });
      if (resolved && resolved.id) seed.id = resolved.id;
    }
  }));
  const exact = [];
  const similarMap = {};
  await Promise.allSettled(seeds.filter(function (seed) { return seed.id; }).map(async function (seed) {
    const cacheKey = 'seed:' + seed.id;
    let entry = oceanArtistCache[cacheKey];
    if (!entry) {
      const results = await Promise.allSettled([oceanFetchArtistTracks(seed.id), api('/artists/' + seed.id + '/brief-info')]);
      let tracks = results[0].status === 'fulfilled' ? results[0].value : [];
      const brief = results[1].status === 'fulfilled' ? results[1].value : null;
      if (!tracks.length && brief && typeof collectArtistTracks === 'function') tracks = collectArtistTracks(brief);
      entry = { tracks: tracks || [], similar: oceanFindSimilar(brief) };
      oceanArtistCache[cacheKey] = entry;
    }
    entry.tracks.forEach(function (track) { track.oceanSeedKind = 'artist'; track.oceanSeedArtist = seed.name; exact.push(track); });
    entry.similar.forEach(function (artist, index) {
      const key = oceanNorm(artist.name);
      if (!key || profile.artists[key]) return;
      if (!similarMap[key]) similarMap[key] = { id: artist.id, name: artist.name, seedName: seed.name, weight: 0 };
      similarMap[key].weight += seed.weight / (1 + index / 3);
    });
  }));
  const similarSeeds = oceanWeightedSample(Object.keys(similarMap).map(function (key) { return similarMap[key]; }), 8, function (artist) { return artist.weight; });
  const similar = [];
  await Promise.allSettled(similarSeeds.map(async function (seed) {
    const tracks = await oceanFetchArtistTracks(seed.id);
    tracks.slice(0, 30).forEach(function (track) { track.oceanSeedKind = 'similar'; track.oceanSeedArtist = seed.seedName; track.oceanSimilarArtist = seed.name; similar.push(track); });
  }));
  return { exact: exact, similar: similar };
}
function oceanBad(track) {
  if (!track || !track.id || !track.title) return true;
  if (oceanIsKnownTrack(track)) return true;
  const d = Number(track.duration) || 0;
  if (d && (d < 55 || d > 540)) return true;
  const s = oceanNorm(track.title + ' ' + (track.genre || ''));
  if (/podcast|dj set|full set|live set|mixtape|album full|hour mix|compilation|type beat/.test(s)) return true;
  if (oceanProfile.disliked.indexOf(String(track.id)) !== -1 || oceanProfile.disliked.indexOf(oceanKey(track)) !== -1) return true;
  if (oceanSettings.explicit === 'block' && (track.explicit || /explicit|fuck|bitch/.test(s))) return true;
  if (!oceanLanguageOk(track)) return true;
  if (track.source === 'soundcloud' && !track.oceanTasteMatch && !track.liked && !likedIds.has(String(track.id))) return true;
  const aggregators = ['русский рэп', 'russian rap', 'русская музыка', 'топ хитов', 'top hits', 'лучшие песни', 'новинки музыки'];
  if (!track.liked && aggregators.indexOf(oceanArtist(track)) !== -1) return true;
  if (likedTracks.length >= 8 && !track.liked && track.oceanSeedKind !== 'artist' && track.oceanSeedKind !== 'similar' && track.oceanSeedKind !== 'liked' && oceanTasteScore(track).score < oceanTasteThreshold()) return true;
  return false;
}
function oceanScore(track) {
  const taste = oceanTasteScore(track);
  track.oceanTaste = taste.score;
  track.oceanStyle = taste.style;
  const s = oceanNorm(track.title + ' ' + (track.genre || '') + ' ' + (track.tagList || ''));
  let score = taste.score * 1.7 + Math.random() * 0.8;
  if (track.liked) score += 5;
  if (track.oceanSeedKind === 'artist') score += 6;
  else if (track.oceanSeedKind === 'similar') score += 4.5;
  else if (track.oceanSeedKind === 'liked') score += 6;
  const known = likedIds.has(String(track.id)) || likedIds.has(track.fullId) || playedTrackIds.indexOf(String(track.id).split(':')[0]) !== -1;
  score += known ? (100 - oceanSettings.novelty) / 35 : oceanSettings.novelty / 45;
  const learned = Math.max(-3, Math.min(3, Number(oceanProfile.artists[oceanArtist(track)]) || 0));
  score += learned * 0.45;
  const history = oceanProfile.tracks[String(track.id)];
  if (history) score += (history.finishes || 0) * 1.2 + (history.ratio || 0) * 1.5 - (history.skips || 0) * 1.1;
  const remix = /remix|ремикс|slowed|sped|edit|bootleg/.test(s);
  score += remix ? (oceanSettings.remix - 45) / 28 : (55 - oceanSettings.remix) / 70;
  if (/phonk|hard|drum|bass|rave|techno|metal|rage|drift|aggressive/.test(s)) score += (oceanSettings.energy - 50) / 28;
  if (/lofi|ambient|chill|acoustic|piano|sleep|calm|indie|dream/.test(s)) score += (50 - oceanSettings.energy) / 28;
  if (track.source === 'soundcloud') {
    const fame = Math.min(7, Math.log10((Number(track.playbackCount) || 0) + 10));
    score += (fame - 3.5) * (oceanSettings.fame - 35) / 70;
    if (track.progressive) score += 0.5;
  }
  track.oceanReason = track.liked ? 'Любимый трек вернулся в поток' : track.oceanSeedKind === 'artist' ? 'Артист из ваших лайков' : track.oceanSeedKind === 'similar' ? 'Похож на ' + (track.oceanSeedArtist || 'ваши лайки') + ' из ваших лайков' : track.oceanSeedKind === 'liked' ? 'SoundCloud по артисту из ваших лайков' : taste.exactNames.length ? 'Артист из ваших лайков' : 'Совпадает со стилем ваших лайков';
  return score;
}
function oceanClean(list, seen) {
  const byKey = {};
  (list || []).forEach(function (t) { if (oceanBad(t)) return; const k = oceanKey(t); if (seen.has(k) || seen.has(String(t.id))) return; const old = byKey[k]; if (!old || (old.source === 'soundcloud' && t.source !== 'soundcloud')) byKey[k] = t; });
  const out = Object.keys(byKey).map(function (k) { return byKey[k]; });
  out.forEach(function (t) { t.oceanScore = oceanScore(t); });
  out.sort(function (a, b) { return b.oceanScore - a.oceanScore; });
  const counts = {}; const limited = [];
  out.forEach(function (t) { const a = oceanArtist(t); counts[a] = (counts[a] || 0) + 1; if (counts[a] <= 2) limited.push(t); });
  return limited;
}
async function oceanSoundCloud(waveTracks) {
  if (!window.desktopAPI || !window.desktopAPI.soundcloudCatalog) return [];
  function collect(tracks, kind, base) {
    const map = {};
    (tracks || []).forEach(function (t, index) {
      if (!t || !oceanLanguageOk(t)) return;
      String(t.artist || '').split(',').forEach(function (raw, pos) {
        const name = raw.trim();
        const key = oceanNorm(name);
        if (!name || key.length < 3) return;
        if (!map[key]) map[key] = { name: name, key: key, kind: kind, titles: [], weight: 0 };
        map[key].weight += base + (pos === 0 ? 2 : 0.7) + Math.max(0, 3 - index / 12) + Math.random() * 2.5;
        if (t.title && map[key].titles.length < 2) map[key].titles.push(String(t.title));
      });
    });
    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.weight - a.weight; });
  }
  const novelty = Number(oceanSettings.novelty) || 50;
  const waveCount = likedTracks.length >= 8 ? 0 : Math.max(2, Math.min(6, Math.round(2 + novelty / 25)));
  const seeds = collect(likedTracks, 'liked', 4).slice(0, 12 - waveCount);
  const used = new Set(seeds.map(function (s) { return s.key; }));
  collect(waveTracks, 'wave', 1).forEach(function (s) {
    if (seeds.length < 12 && !used.has(s.key)) { seeds.push(s); used.add(s.key); }
  });
  if (!seeds.length) return [];
  function queriesFor(seed) {
    const plainWord = /^[a-zа-я]+$/.test(seed.key);
    if (plainWord && seed.key.length <= 10 && seed.titles.length) return [seed.name, seed.name + ' ' + seed.titles[0]];
    return [seed.name];
  }
  const aggregators = ['русский рэп', 'russian rap', 'русская музыка', 'топ хитов', 'top hits', 'music box', 'лучшие песни', 'новинки музыки', 'хиты 20', 'rap music', 'hip hop music'];
  function creditParts(t) {
    const title = String(t.title || '');
    const parts = [t.artist];
    const dashParts = title.split(/\s[-–—]\s/);
    if (dashParts.length > 1) parts.push(dashParts[0]);
    const featMatch = title.match(/(?:feat\.?|ft\.?|with)\s+([^)\]\-–—]+)/i);
    if (featMatch) parts.push(featMatch[1]);
    return parts.map(function (part) { return oceanNorm(part); }).filter(Boolean);
  }
  function matches(t, seed) {
    const compactSeed = seed.key.replace(/ /g, '');
    return creditParts(t).some(function (part) {
      if ((' ' + part + ' ').indexOf(' ' + seed.key + ' ') !== -1) return true;
      return part.split(' ').some(function (token) { return token === compactSeed; });
    });
  }
  const jobs = [];
  seeds.forEach(function (seed) { queriesFor(seed).forEach(function (query) { jobs.push({ seed: seed, query: query }); }); });
  const settled = await Promise.allSettled(jobs.map(function (job) { return window.desktopAPI.soundcloudCatalog(job.query); }));
  const byId = {};
  settled.forEach(function (r, i) {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) return;
    const seed = jobs[i].seed;
    r.value.forEach(function (t) {
      if (!t || byId[String(t.id)]) return;
      const uploader = oceanNorm(t.artist);
      if (aggregators.some(function (x) { return uploader.indexOf(x) !== -1; })) return;
      if (!matches(t, seed)) return;
      if (!oceanLanguageOk(t)) return;
      t.oceanTasteMatch = true;
      t.oceanSeedKind = seed.kind;
      t.oceanSeedArtist = seed.name;
      byId[String(t.id)] = t;
    });
  });
  return Object.keys(byId).map(function (k) { return byId[k]; });
}
async function oceanBatch(target, append) {
  target = target || 18;
  const batchSignature = oceanSettingsSignature();
  const seen = new Set();
  queue.forEach(function (t) { seen.add(oceanKey(t)); seen.add(String(t.id)); });
  const knownPromise = oceanSettings.skipKnown ? refreshKnownWaveTracks(false).then(function (ids) { oceanRefreshKnownCache(ids); }).catch(function () { oceanRefreshKnownCache(); }) : Promise.resolve();
  if (oceanSettings.skipKnown) oceanRefreshKnownCache();
  const scShare = Math.max(0, Math.min(100, Number(oceanSettings.scShare) || 50));
  const novelty = Math.max(0, Math.min(100, Number(oceanSettings.novelty) || 50));
  const jobs = await Promise.allSettled([
    fetchWaveBatch(Math.max(8, Math.round(target * 0.75)), append, { maxRounds: 10, budgetMs: 9000 }),
    oceanArtistPool(),
    scShare > 0 ? oceanSoundCloud([]) : Promise.resolve([])
  ]);
  if (batchSignature !== oceanSettingsSignature()) return [];
  let waveRaw = jobs[0].status === 'fulfilled' ? jobs[0].value : [];
  const artistPool = jobs[1].status === 'fulfilled' ? jobs[1].value : { exact: [], similar: [] };
  const scRaw = jobs[2].status === 'fulfilled' ? jobs[2].value : [];
  if (!waveRaw.length) {
    try { waveRaw = await fetchWaveBatch(10, append, { maxRounds: 12, budgetMs: 9000, allowUnknownLanguage: false, ignoreSkipKnown: true, ignoreHistory: true, ignoreExclude: true }); } catch (error) {}
  }
  await knownPromise;
  if (batchSignature !== oceanSettingsSignature()) return [];
  function cleanPool(list) {
    const cleaned = oceanClean(list || [], seen);
    cleaned.forEach(function (t) { seen.add(oceanKey(t)); seen.add(String(t.id)); });
    return cleaned;
  }
  const exactPool = cleanPool(artistPool.exact);
  const similarPool = cleanPool(artistPool.similar).filter(function (t) { return (t.oceanStyle || 0) >= 0.7; });
  const scPool = cleanPool(scRaw);
  const familiarRaw = oceanWeightedSample(likedTracks.slice(), Math.min(likedTracks.length, 40), function (t) { return 1 + Math.max(0, 2 - likedTracks.indexOf(t) / 30); });
  const familiarPool = cleanPool(familiarRaw);
  const wavePool = cleanPool(waveRaw);
  const pools = { exact: exactPool, similar: similarPool, sc: scPool, familiar: familiarPool, wave: wavePool };
  const quotas = {
    exact: Math.max(2, Math.round(target * (0.48 - novelty / 700))),
    similar: Math.max(2, Math.round(target * (0.28 + novelty / 700))),
    sc: Math.round(target * scShare / 100 * 0.55),
    familiar: Math.max(1, Math.round(target * (100 - novelty) / 300)),
    wave: Math.round(target * novelty / 450)
  };
  const order = ['exact', 'similar', 'sc', 'familiar', 'wave'];
  const pattern = [];
  const patternCounts = { exact: 0, similar: 0, sc: 0, familiar: 0, wave: 0 };
  for (let i = 0; i < target; i++) {
    let best = 'exact';
    let bestDeficit = -Infinity;
    order.forEach(function (name) {
      const deficit = quotas[name] * (i + 1) / target - patternCounts[name];
      if (deficit > bestDeficit) { bestDeficit = deficit; best = name; }
    });
    pattern.push(best);
    patternCounts[best]++;
  }
  if (exactPool.length) pattern[0] = 'exact';
  else if (familiarPool.length) pattern[0] = 'familiar';
  else if (similarPool.length) pattern[0] = 'similar';
  const out = [];
  const artistCounts = {};
  function pickFrom(name, relaxed) {
    const pool = pools[name];
    if (!pool || !pool.length) return null;
    const previous = out.length ? oceanArtist(out[out.length - 1]) : '';
    let index = pool.findIndex(function (t) { const a = oceanArtist(t); return (relaxed || a !== previous) && (artistCounts[a] || 0) < 2; });
    if (index === -1 && relaxed) index = 0;
    if (index === -1) return null;
    const track = pool.splice(index, 1)[0];
    const artist = oceanArtist(track);
    artistCounts[artist] = (artistCounts[artist] || 0) + 1;
    out.push(track);
    return track;
  }
  pattern.forEach(function (name) {
    if (out.length >= target) return;
    if (!pickFrom(name, false)) {
      for (let i = 0; i < order.length && out.length < target; i++) { if (pickFrom(order[i], false)) break; }
    }
  });
  while (out.length < target) {
    let picked = null;
    for (let i = 0; i < order.length && !picked; i++) picked = pickFrom(order[i], false);
    if (!picked) {
      for (let i = 0; i < order.length && !picked; i++) picked = pickFrom(order[i], true);
    }
    if (!picked) break;
  }
  if (batchSignature !== oceanSettingsSignature()) return [];
  return out.filter(Boolean).slice(0, target);
}
function oceanRecord(track, seconds, forced) {
  if (!track || !oceanActive) return;
  const id = String(track.id);
  const now = Date.now();
  if (oceanLastRecord.id === id && now - oceanLastRecord.at < 3000) return;
  if (!forced && Number(seconds) < 1) return;
  const duration = Number(track.duration) || Number(audio.duration) || 0;
  const ratio = forced === 'finished' ? 1 : duration ? Math.max(0, Math.min(1, (Number(seconds) || 0) / duration)) : (Number(seconds) > 30 ? 0.5 : 0);
  oceanLastRecord = { id: id, at: now };
  const h = oceanProfile.tracks[id] || { plays: 0, finishes: 0, skips: 0, ratio: 0 };
  h.plays++; h.key = oceanKey(track); h.ratio = Math.max(h.ratio || 0, ratio); h.at = now;
  const artist = oceanArtist(track);
  if (ratio >= 0.82) { h.finishes++; oceanBump(oceanProfile.artists, artist, 1.2); oceanBump(oceanProfile.genres, oceanGenre(track), 0.8); oceanBump(oceanProfile.sources, track.source || 'yandex', 0.35); oceanProfile.skipStreak = []; }
  else if (ratio >= 0.45) { oceanBump(oceanProfile.artists, artist, 0.35); oceanProfile.skipStreak = []; }
  else if (ratio < 0.3) {
    h.skips++;
    oceanProfile.skipStreak = (oceanProfile.skipStreak || []).concat([{ artist: artist, genre: oceanGenre(track), source: track.source || 'yandex' }]).slice(-6);
    oceanBump(oceanProfile.artists, artist, -0.18);
    if (oceanProfile.skipStreak.length >= 3) { oceanProfile.skipStreak.forEach(function (x) { oceanBump(oceanProfile.artists, x.artist, -1.1); oceanBump(oceanProfile.genres, x.genre, -0.8); oceanBump(oceanProfile.sources, x.source, -0.3); }); oceanProfile.skipStreak = []; if (waveActive && queue.length > current + 2) { queue = queue.slice(0, current + 2); setTimeout(function () { appendWaveTracks(20); }, 300); } }
  }
  oceanProfile.tracks[id] = h; oceanSave();
}
const oceanOriginalTrackChange = handleWaveTrackChange;
handleWaveTrackChange = function (previousTrack, nextTrack) { try { if (previousTrack && previousTrack !== nextTrack) oceanRecord(previousTrack, audio.currentTime || 0); } catch (error) {} return oceanOriginalTrackChange(previousTrack, nextTrack); };
const oceanOriginalToggleLike = toggleLike;
toggleLike = async function (track, element) {
  if (track && track.source === 'soundcloud') {
    track.liked = !track.liked;
    if (track.liked) { likedIds.add(String(track.id)); if (!likedTracks.some(function (t) { return String(t.id) === String(track.id); })) likedTracks.unshift(track); }
    else { likedIds.delete(String(track.id)); likedTracks = likedTracks.filter(function (t) { return String(t.id) !== String(track.id); }); }
    if (element) { element.classList.toggle('liked', track.liked); element.innerHTML = ICONS.heart; element.setAttribute('aria-pressed', String(track.liked)); }
    syncNowLike(); renderList(favoritesList, likedTracks, 'В разделе «Мне нравится» пока нет треков.');
  } else await oceanOriginalToggleLike(track, element);
  if (track) { oceanBump(oceanProfile.artists, oceanArtist(track), track.liked ? 2.5 : -1.5); oceanBump(oceanProfile.genres, oceanGenre(track), track.liked ? 1.2 : -0.7); oceanSave(); }
};
function oceanApplyPreset(name) {
  oceanPreset = OCEAN_PRESETS[name] ? name : 'flow';
  const taste = { language: oceanSettings.language || 'auto', explicit: oceanSettings.explicit || 'auto', likeInfluence: oceanSettings.likeInfluence || 75, skipKnown: Boolean(oceanSettings.skipKnown) };
  oceanSettings = Object.assign({}, OCEAN_PRESETS[oceanPreset], taste);
  oceanSyncToAppSettings();
}
async function loadWave(presetName) {
  if (!isReal()) return openModal();
  const loadSeqOcean = ++oceanLoadSeq;
  if (typeof presetName === 'string' && OCEAN_PRESETS[presetName]) oceanApplyPreset(presetName);
  else oceanSyncToAppSettings();
  oceanActive = true; waveStation = 'user:onyourwave'; waveSeedId = null;
  showView('home');
  accountStatus.textContent = 'Вайбик собирает ' + OCEAN_PRESETS[oceanPreset].label;
  try { localStorage.setItem('oceanSeen', '1'); } catch (error) {}
  await Promise.race([applyWaveSettings(), new Promise(function (resolve) { setTimeout(resolve, 700); })]);
  if (loadSeqOcean !== oceanLoadSeq) return;
  let tracks = await oceanBatch(18, false);
  if (loadSeqOcean !== oceanLoadSeq) return;
  if (!tracks.length) tracks = await oceanBatch(24, false);
  if (loadSeqOcean !== oceanLoadSeq) return;
  if (!tracks.length) { oceanActive = false; accountStatus.textContent = 'океан пока не нашёл треки под выбранные настройки, попробуйте ещё раз'; return; }
  ['shuffleBtn', 'repeatBtn'].forEach(function (id) { const b = document.getElementById(id); if (b) { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); } });
  setQueue(tracks, 'Вайб-океан · ' + OCEAN_PRESETS[oceanPreset].label, true, true);
  oceanActive = true;
  accountStatus.textContent = 'Вайб-океан играет · ' + OCEAN_PRESETS[oceanPreset].label;
  oceanSyncControls(); oceanSyncPanel();
}
async function appendWaveTracks(target) {
  if (!waveActive || waveFetching) return 0;
  waveFetching = true;
  const appendSignature = oceanSettingsSignature();
  const appendSeq = oceanLoadSeq;
  try {
    const more = oceanActive ? await oceanBatch(target || 20, true) : await fetchWaveBatch(target || 16, true, { maxRounds: 10, budgetMs: 10000 });
    if (appendSignature !== oceanSettingsSignature() || appendSeq !== oceanLoadSeq) return 0;
    if (more.length) { queue = queue.concat(more); renderMain(); }
    return more.length;
  } finally { waveFetching = false; }
}
function oceanSyncControls() {
  document.querySelectorAll('[data-ocean-preset]').forEach(function (b) { b.classList.toggle('active', b.dataset.oceanPreset === oceanPreset); });
  document.querySelectorAll('[data-ocean-range]').forEach(function (input) { input.value = oceanSettings[input.dataset.oceanRange]; const out = document.querySelector('[data-ocean-value=' + input.dataset.oceanRange + ']'); if (out) out.textContent = input.value + '%'; });
  document.querySelectorAll('[data-ocean-select]').forEach(function (s) { s.value = oceanSettings[s.dataset.oceanSelect] || 'auto'; });
  const prev = document.getElementById('oceanPrevious'); if (prev) prev.textContent = 'Прошлый выбор · ' + OCEAN_PRESETS[oceanPreset].label;
  const first = document.getElementById('oceanFirstRun'); if (first) first.hidden = localStorage.getItem('oceanSeen') === '1';
}
function oceanSyncPanel() {
  const track = waveActive && oceanActive ? queue[current] : null;
  const source = document.getElementById('oceanSource'); const reason = document.getElementById('oceanReason'); const reaction = document.getElementById('oceanReaction'); const like = document.getElementById('oceanLike');
  if (source) source.textContent = track ? (track.source === 'soundcloud' ? 'SoundCloud' : 'Яндекс Музыка') : 'Яндекс + SoundCloud';
  if (reason) reason.textContent = track && track.oceanReason ? track.oceanReason : 'Океан учится на лайках, истории и дослушиваниях';
  if (reaction) reaction.textContent = track ? OCEAN_PRESETS[oceanPreset].reaction : 'Выберите настроение или продолжите прошлый выбор';
  if (like) { like.textContent = track && track.liked ? '♥' : '♡'; like.classList.toggle('active', Boolean(track && track.liked)); }
}
(function oceanInit() {
  appSettings.waveSkipKnown = Boolean(oceanSettings.skipKnown); applyAppSettings();
  const settings = document.getElementById('waveSettings');
  if (settings) { const h = settings.querySelector('h3'); if (h) h.textContent = 'Вайб-океан'; const p = settings.querySelector('p'); if (p) p.textContent = 'Пресет задаёт старт под настроение, а ползунки ниже полностью ваши.'; }
  if (settings && !document.getElementById('oceanSliders')) {
    const box = document.createElement('div'); box.id = 'oceanSliders'; box.className = 'ocean-sliders';
    const rows = [['scShare', 'Доля SoundCloud'], ['novelty', 'Новизна'], ['energy', 'Энергия'], ['fame', 'Известность артистов'], ['remix', 'Ремиксы'], ['likeInfluence', 'Сила лайков']];
    box.innerHTML = '<h4>Настройки океана</h4><p>Язык и откровенные тексты можно выбрать здесь или оставить океану по вкусу.</p>' + rows.map(function (r) { return '<label><span>' + r[1] + ' <b data-ocean-value=' + r[0] + '></b></span><input type=range min=0 max=100 data-ocean-range=' + r[0] + '></label>'; }).join('') + '<label>Язык <select data-ocean-select=language><option value=auto>По вкусу</option><option value=any>Любой</option><option value=ru>Русский</option><option value=en>Иностранный</option><option value=without-words>Без слов</option></select></label><label>Откровенные тексты <select data-ocean-select=explicit><option value=auto>По вкусу</option><option value=allow>Можно</option><option value=block>Не надо</option></select></label>';
    settings.appendChild(box);
  }
  document.querySelectorAll('[data-ocean-preset]').forEach(function (b) { b.addEventListener('click', function () { loadWave(b.dataset.oceanPreset); }); });
  const prev = document.getElementById('oceanPrevious'); if (prev) prev.addEventListener('click', function () { loadWave(); });
  const like = document.getElementById('oceanLike'); if (like) like.addEventListener('click', function () { if (queue[current]) toggleLike(queue[current], null).then(oceanSyncPanel); });
  const dislike = document.getElementById('oceanDislike');
  if (dislike) dislike.addEventListener('click', function () { const t = queue[current]; if (!t) return; oceanProfile.disliked = Array.from(new Set((oceanProfile.disliked || []).concat([String(t.id), oceanKey(t)]))).slice(-800); oceanBump(oceanProfile.artists, oceanArtist(t), -2); oceanBump(oceanProfile.genres, oceanGenre(t), -1); oceanSave(); nextTrack(true, 'skip'); });
  document.querySelectorAll('[data-ocean-range]').forEach(function (input) { input.addEventListener('input', function () { oceanSettings[input.dataset.oceanRange] = Number(input.value); oceanSave(); oceanSyncControls(); restartOceanWithSettings(650); }); input.addEventListener('change', function () { oceanSettings[input.dataset.oceanRange] = Number(input.value); restartOceanWithSettings(0); }); });
  document.querySelectorAll('[data-ocean-select]').forEach(function (s) { s.addEventListener('change', function () { oceanSettings[s.dataset.oceanSelect] = s.value; restartOceanWithSettings(0); }); });
  const nowLike = document.getElementById('nowLike');
  if (nowLike) nowLike.addEventListener('click', function () { const t = queue[current]; if (t) setTimeout(function () { oceanBump(oceanProfile.artists, oceanArtist(t), t.liked ? 2.5 : -1.5); oceanBump(oceanProfile.genres, oceanGenre(t), t.liked ? 1.2 : -0.7); oceanSave(); oceanSyncPanel(); }, 60); });
  audio.addEventListener('ended', function () { if (oceanActive && queue[current]) oceanRecord(queue[current], audio.duration || queue[current].duration, 'finished'); });
  oceanSyncControls(); oceanSyncPanel();
  setInterval(oceanSyncPanel, 600);
})();



/* vibik-invite-js */
(function vibikInviteInit() {
  const profile = document.querySelector('.profile');
  const avatar = document.getElementById('profileAvatar');
  if (!profile || !avatar || document.getElementById('vibikInvite')) return;
  const phrases = [
    'Я предлагаю запустить Вайб-Океан. Как тебе?',
    'Включаем Вайб-Океан? Я уже настроил волны под тебя.',
    'Запустить Вайб-Океан? Соберу поток из Яндекса и SoundCloud.',
    'Может, сразу в Вайб-Океан? Там будет твой вайб.',
    'Я готов нырнуть в Вайб-Океан. Ты со мной?',
    'Как насчёт Вайб-Океана? Начну с твоего прошлого настроения.',
    'Вайб-Океан уже шумит рядом. Включаем?',
    'Предлагаю Вайб-Океан. Подберу треки под твой вкус.',
    'Запускаем океан? Я смешаю знакомое и новое.',
    'Что скажешь про Вайб-Океан? Первая волна уже готова.',
    'Я принёс тебе Вайб-Океан. Нажимай, и поплыли.',
    'Включай Вайб-Океан со мной. Дальше я сам поведу поток.'
  ];
  const invite = document.createElement('section');
  invite.id = 'vibikInvite';
  invite.className = 'vibik-invite';
  invite.hidden = true;
  invite.setAttribute('role', 'dialog');
  invite.setAttribute('aria-label', 'Предложение Вайбика');
  invite.setAttribute('aria-describedby', 'vibikInviteText');
  const armSvg = '<svg class="vibik-invite-arm" viewBox="0 0 368 104" aria-hidden="true"><g class="vibik-arm-sleeve"><rect x="302" y="-8" width="62" height="38" rx="14" transform="rotate(-16 333 11)"/></g><path class="vibik-arm-line" d="M326 10 C292 24 252 40 214 50"/><g class="vibik-hand"><ellipse class="vibik-finger" cx="150" cy="38" rx="11" ry="17"/><ellipse class="vibik-finger" cx="172" cy="36" rx="11" ry="18"/><ellipse class="vibik-finger" cx="194" cy="36" rx="11" ry="18"/><ellipse class="vibik-finger" cx="215" cy="39" rx="11" ry="16"/><ellipse class="vibik-palm" cx="184" cy="60" rx="46" ry="29"/><ellipse class="vibik-thumb" cx="118" cy="66" rx="12" ry="20" transform="rotate(28 118 66)"/></g></svg>';
  invite.innerHTML = '<div class="vibik-invite-stage">' + armSvg + '<button type="button" class="vibik-invite-agree" id="vibikInviteAgree">Я согласен</button></div>' + '<div class="vibik-invite-cloud"><span class="vibik-invite-tail" aria-hidden="true"></span><button type="button" class="vibik-invite-close" id="vibikInviteClose" aria-label="Закрыть предложение">×</button><p id="vibikInviteText"></p><div class="vibik-invite-actions"><button type="button" class="vibik-invite-later" id="vibikInviteLater">Не сейчас</button></div></div>';
  document.body.appendChild(invite);
  const textEl = document.getElementById('vibikInviteText');
  const agreeButton = document.getElementById('vibikInviteAgree');
  const laterButton = document.getElementById('vibikInviteLater');
  const closeButton = document.getElementById('vibikInviteClose');
  let shownThisLaunch = false;
  let dismissedThisLaunch = false;
  let autoTimer = null;
  let inviteWaveWasActive = false;
  function pickPhrase() {
    let last = '';
    try { last = localStorage.getItem('vibikInviteLastPhrase') || ''; } catch (error) {}
    const choices = phrases.filter(function (phrase) { return phrase !== last; });
    const phrase = choices[Math.floor(Math.random() * choices.length)] || phrases[0];
    try { localStorage.setItem('vibikInviteLastPhrase', phrase); } catch (error) {}
    return phrase;
  }
  function positionInvite() {
    if (invite.hidden) return;
    const avatarRect = avatar.getBoundingClientRect();
    const profileRect = profile.getBoundingClientRect();
    const anchorX = avatarRect.width ? avatarRect.left + avatarRect.width / 2 : profileRect.left + profileRect.width / 2;
    const anchorY = avatarRect.height ? avatarRect.bottom : profileRect.bottom;
    const width = invite.offsetWidth || 368;
    let left = anchorX - width * 0.897;
    left = Math.max(12, Math.min(left, window.innerWidth - width - 12));
    const top = Math.max(8, anchorY - 8);
    invite.style.left = left + 'px';
    invite.style.top = top + 'px';
    invite.style.setProperty('--vibik-anchor-x', (anchorX - left) + 'px');
  }
  function inviteReady() {
    try {
      if (typeof isReal !== 'function' || !isReal()) return false;
      if (typeof authRequired !== 'undefined' && authRequired) return false;
      const modalEl = document.getElementById('settingsModal');
      if (modalEl && !modalEl.hidden) return false;
      const karaokeEl = document.getElementById('karaokeOverlay');
      if (karaokeEl && !karaokeEl.hidden) return false;
      return true;
    } catch (error) { return false; }
  }
  function hideInvite(markDismissed) {
    if (invite.hidden) return;
    if (markDismissed) dismissedThisLaunch = true;
    invite.classList.remove('is-visible');
    if (autoTimer) clearTimeout(autoTimer);
    setTimeout(function () { invite.hidden = true; }, 280);
    try { profile.dataset.emotion = 'calm'; } catch (error) {}
  }
  function showInvite(force) {
    if (!invite.hidden && invite.classList.contains('is-visible')) return;
    if (!force && (shownThisLaunch || dismissedThisLaunch)) return;
    if (!force && !inviteReady()) return;
    textEl.textContent = pickPhrase();
    invite.hidden = false;
    shownThisLaunch = true;
    inviteWaveWasActive = Boolean((typeof waveActive !== 'undefined' && waveActive) || (typeof oceanActive !== 'undefined' && oceanActive));
    positionInvite();
    window.requestAnimationFrame(function () { invite.classList.add('is-visible'); positionInvite(); });
    try { profile.dataset.emotion = 'happy'; } catch (error) {}
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = setTimeout(function () { hideInvite(false); }, 35000);
  }
  agreeButton.addEventListener('click', function () {
    hideInvite(false);
    try { profile.dataset.emotion = 'excited'; } catch (error) {}
    if (typeof loadWave === 'function') { const result = loadWave(); if (result && result.catch) result.catch(function () {}); }
  });
  laterButton.addEventListener('click', function () { hideInvite(true); });
  closeButton.addEventListener('click', function () { hideInvite(true); });
  profile.addEventListener('click', function () { if (!invite.hidden) hideInvite(false); }, true);
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && !invite.hidden) hideInvite(true); });
  window.addEventListener('resize', positionInvite);
  setInterval(function () {
    if (invite.hidden) return;
    positionInvite();
    if (!inviteWaveWasActive && ((typeof waveActive !== 'undefined' && waveActive) || (typeof oceanActive !== 'undefined' && oceanActive))) hideInvite(false);
  }, 600);
  let tries = 0;
  const poll = setInterval(function () {
    tries++;
    if (shownThisLaunch || dismissedThisLaunch || tries > 240) { clearInterval(poll); return; }
    if (inviteReady()) { clearInterval(poll); setTimeout(function () { showInvite(false); }, 900); }
  }, 400);
  window.showVibikInvite = function (force) { showInvite(Boolean(force)); };
})();

/* crossfade-and-ocean-extra 1.2.0 */
(function crossfadeAndOceanExtraInit() {
  function stored(key) { try { return localStorage.getItem(key); } catch (error) { return null; } }
  function clampDuration(value) { value = Number(value); if (!isFinite(value)) value = 6; return Math.max(1, Math.min(12, value)); }
  const crossfade = { enabled: stored('crossfadeEnabled') !== 'false', duration: clampDuration(stored('crossfadeDuration') || 6), fadeAudio: new Audio(), active: false, pending: false, ramping: false, paused: false, tailSilent: false, incomingFactor: 1, outgoingStartFactor: 1, progress: 0, rampDuration: 0, elapsed: 0, startedAt: 0, pendingLoadSeq: 0, transitionKey: '', raf: 0, pendingTimer: 0, pendingFadeTimer: 0, outgoingTrackId: '', incomingTrackId: '' };
  crossfade.fadeAudio.preload = 'auto';
  crossfade.fadeAudio.crossOrigin = 'anonymous';
  function syncCrossfadeControls() { const toggle = document.getElementById('crossfadeToggle'); const range = document.getElementById('crossfadeDuration'); const value = document.getElementById('crossfadeDurationValue'); if (toggle) toggle.checked = crossfade.enabled; if (range) { range.value = crossfade.duration; range.disabled = !crossfade.enabled; } if (value) value.textContent = crossfade.duration + ' сек'; }
  function saveCrossfade() { try { localStorage.setItem('crossfadeEnabled', String(crossfade.enabled)); localStorage.setItem('crossfadeDuration', String(crossfade.duration)); } catch (error) {} syncCrossfadeControls(); }
  function headroom() { const maxGain = eqState.enabled ? Math.max(0, Math.max.apply(null, eqState.gains)) : 0; return Math.pow(10, -maxGain / 36); }
  function setIncomingFactor(factor) { crossfade.incomingFactor = Math.max(0, Math.min(1, factor)); if (eqGain && audioContext) { try { eqGain.gain.cancelScheduledValues(audioContext.currentTime); eqGain.gain.setTargetAtTime(currentVolume * headroom() * crossfade.incomingFactor, audioContext.currentTime, 0.03); } catch (error) {} audio.volume = 1; } else audio.volume = currentVolume * crossfade.incomingFactor; }
  function clearCrossfadeTimers() { if (crossfade.raf) cancelAnimationFrame(crossfade.raf); if (crossfade.pendingTimer) clearTimeout(crossfade.pendingTimer); if (crossfade.pendingFadeTimer) clearInterval(crossfade.pendingFadeTimer); crossfade.raf = 0; crossfade.pendingTimer = 0; crossfade.pendingFadeTimer = 0; }
  function stopFadeAudio() { try { crossfade.fadeAudio.pause(); } catch (error) {} crossfade.fadeAudio.removeAttribute('src'); try { crossfade.fadeAudio.load(); } catch (error) {} }
  function finishCrossfade() { clearCrossfadeTimers(); crossfade.active = false; crossfade.pending = false; crossfade.ramping = false; crossfade.paused = false; crossfade.tailSilent = false; crossfade.progress = 0; crossfade.transitionKey = ''; crossfade.incomingFactor = 1; stopFadeAudio(); try { applyVolume(); } catch (error) { audio.volume = currentVolume; } }
  function rampTick(now) { if (!crossfade.ramping || crossfade.paused) return; const elapsed = crossfade.elapsed + (now - crossfade.startedAt) / 1000; const progress = Math.min(1, elapsed / crossfade.rampDuration); crossfade.progress = progress; setIncomingFactor(Math.sin(progress * Math.PI / 2)); crossfade.fadeAudio.volume = Math.max(0, Math.min(1, currentVolume * crossfade.outgoingStartFactor * Math.cos(progress * Math.PI / 2))); if (progress >= 1) { finishCrossfade(); return; } crossfade.raf = requestAnimationFrame(rampTick); }
  function startRamp() { if (!crossfade.active || crossfade.ramping) return; clearCrossfadeTimers(); crossfade.pending = false; crossfade.ramping = true; crossfade.paused = false; crossfade.elapsed = 0; crossfade.progress = 0; crossfade.outgoingStartFactor = crossfade.tailSilent || currentVolume <= 0 ? 0 : Math.max(0, Math.min(1, crossfade.fadeAudio.volume / currentVolume)); if (!crossfade.tailSilent && crossfade.fadeAudio.src && crossfade.fadeAudio.paused && !crossfade.fadeAudio.ended) { const promise = crossfade.fadeAudio.play(); if (promise && promise.catch) promise.catch(function () {}); } let remaining = Infinity; try { if (isFinite(crossfade.fadeAudio.duration)) remaining = crossfade.fadeAudio.duration - crossfade.fadeAudio.currentTime; } catch (error) {} crossfade.rampDuration = Math.max(0.8, Math.min(crossfade.duration, isFinite(remaining) ? remaining : crossfade.duration)); crossfade.startedAt = performance.now(); crossfade.raf = requestAnimationFrame(rampTick); }
  function fadePendingTail() { if (!crossfade.active || !crossfade.pending || crossfade.paused) return; const startVolume = crossfade.fadeAudio.volume; const startedAt = performance.now(); crossfade.pendingFadeTimer = setInterval(function () { const progress = Math.min(1, (performance.now() - startedAt) / 1200); crossfade.fadeAudio.volume = startVolume * (1 - progress); if (progress >= 1) { clearInterval(crossfade.pendingFadeTimer); crossfade.pendingFadeTimer = 0; crossfade.tailSilent = true; try { crossfade.fadeAudio.pause(); } catch (error) {} } }, 50); }
  function startOutgoingTail(track) { const fade = crossfade.fadeAudio; const startAt = Math.max(0, audio.currentTime || 0); clearCrossfadeTimers(); try { fade.pause(); } catch (error) {} fade.src = audio.currentSrc || audio.src; fade.playbackRate = audio.playbackRate || 1; fade.volume = Math.max(0, Math.min(1, currentVolume)); try { fade.currentTime = startAt; } catch (error) {} fade.addEventListener('loadedmetadata', function () { if (Math.abs(fade.currentTime - startAt) > 1.5) { try { fade.currentTime = startAt; } catch (error) {} } }, { once: true }); crossfade.active = true; crossfade.pending = true; crossfade.ramping = false; crossfade.paused = false; crossfade.tailSilent = false; crossfade.progress = 0; crossfade.outgoingTrackId = String(track.id); const promise = fade.play(); if (promise && promise.catch) promise.catch(function () {}); crossfade.pendingTimer = setTimeout(fadePendingTail, Math.max(2500, crossfade.duration * 1000)); }
  const originalLoadTrack = loadTrack;
  loadTrack = function (index, autoplay) { const outgoing = queue[current]; const incoming = queue.length ? queue[(index + queue.length) % queue.length] : null; const shouldFade = crossfade.enabled && autoplay && outgoing && incoming && audio.src && !audio.paused && !audio.ended && loadedAudioTrackId === String(outgoing.id) && audio.currentTime > 0.5; if (shouldFade) { if (!crossfade.active || crossfade.ramping) startOutgoingTail(outgoing); crossfade.incomingTrackId = String(incoming.id); setIncomingFactor(0); } else if (!autoplay || !crossfade.enabled) { if (crossfade.active) finishCrossfade(); } const result = originalLoadTrack(index, autoplay); if (crossfade.active && autoplay) crossfade.pendingLoadSeq = loadSeq; else if (crossfade.transitionKey) crossfade.transitionKey = ''; return result; };
  const originalApplyVolume = applyVolume;
  applyVolume = function () { originalApplyVolume(); if (crossfade.active) { setIncomingFactor(crossfade.incomingFactor); if (crossfade.pending && !crossfade.pendingFadeTimer && !crossfade.tailSilent) crossfade.fadeAudio.volume = Math.max(0, Math.min(1, currentVolume)); } };
  const originalPausePlayback = pausePlayback;
  pausePlayback = function () { originalPausePlayback(); if (!crossfade.active) return; crossfade.paused = true; if (crossfade.ramping) { crossfade.elapsed += (performance.now() - crossfade.startedAt) / 1000; if (crossfade.raf) cancelAnimationFrame(crossfade.raf); crossfade.raf = 0; } try { crossfade.fadeAudio.pause(); } catch (error) {} };
  audio.addEventListener('play', function () { if (!crossfade.active || !crossfade.paused) return; crossfade.paused = false; if (!crossfade.tailSilent && crossfade.fadeAudio.src && crossfade.fadeAudio.volume > 0.001) { const promise = crossfade.fadeAudio.play(); if (promise && promise.catch) promise.catch(function () {}); } if (crossfade.ramping) { crossfade.startedAt = performance.now(); crossfade.raf = requestAnimationFrame(rampTick); } });
  audio.addEventListener('playing', function () { if (crossfade.active && crossfade.pending && (!crossfade.pendingLoadSeq || loadSeq === crossfade.pendingLoadSeq)) startRamp(); });
  crossfade.fadeAudio.addEventListener('ended', function () { if (crossfade.active) finishCrossfade(); });
  audio.addEventListener('ended', function (event) { if (crossfade.transitionKey && !crossfade.active) event.stopImmediatePropagation(); }, true);
  audio.addEventListener('timeupdate', function () { if (!crossfade.enabled || crossfade.active || trackLoading || audio.paused || audio.ended) return; const track = queue[current]; if (!track || loadedAudioTrackId !== String(track.id)) return; const duration = audio.duration; if (!isFinite(duration) || duration < 20) return; const remaining = duration - audio.currentTime; const lead = Math.min(crossfade.duration, Math.max(1, duration / 6)); if (remaining > lead || remaining < 0.25) return; const key = String(track.id) + ':' + Math.floor(duration); if (crossfade.transitionKey === key) return; crossfade.transitionKey = key; const repeat = document.getElementById('repeatBtn'); if (repeat && repeat.classList.contains('on')) loadTrack(current, true); else { try { waveFinishType = 'trackFinished'; } catch (error) {} const result = nextTrack(true, 'trackFinished'); if (result && result.catch) result.catch(function () { crossfade.transitionKey = ''; }); } });
  function createCrossfadeSettings() { const host = document.getElementById('appSettings'); if (!host || document.getElementById('crossfadeSettings')) return; const section = document.createElement('section'); section.className = 'settings-group crossfade-settings'; section.id = 'crossfadeSettings'; section.innerHTML = '<h3>Плавный переход</h3><p>Следующий трек мягко входит поверх хвоста текущего. Длительность задаёт длину перехода и момент запуска следующего трека перед финалом.</p><label class="discord-toggle"><span><strong>Плавный переход между треками</strong><small>Работает при ручном переключении и в конце трека</small></span><input type="checkbox" id="crossfadeToggle"></label><label class="crossfade-duration"><span><strong>Длительность перехода</strong><b id="crossfadeDurationValue"></b></span><input type="range" id="crossfadeDuration" min="1" max="12" step="1"></label>'; host.appendChild(section); document.getElementById('crossfadeToggle').addEventListener('change', function (event) { crossfade.enabled = Boolean(event.target.checked); saveCrossfade(); if (!crossfade.enabled && crossfade.active) finishCrossfade(); }); document.getElementById('crossfadeDuration').addEventListener('input', function (event) { crossfade.duration = clampDuration(event.target.value); saveCrossfade(); }); syncCrossfadeControls(); }
  createCrossfadeSettings();
  window.__yandexVibeCrossfade = crossfade;
  function prefOptions(pref, fallback) { const buttons = Array.from(document.querySelectorAll('[data-pref="' + pref + '"]')); return buttons.length ? buttons.map(function (button) { return [button.dataset.value, button.textContent.trim()]; }) : fallback; }
  function selectField(id, label, options) { return '<label class="ocean-extra-field"><span>' + label + '</span><select id="' + id + '">' + options.map(function (option) { return '<option value="' + option[0] + '">' + option[1] + '</option>'; }).join('') + '</select></label>'; }
  function setSelectValue(select, value, fallback) { if (!select) return; select.value = value; if (select.value !== value) select.value = fallback; }
  function syncOceanExtraControls() { setSelectValue(document.getElementById('oceanMoodSelect'), oceanSettings.mood || appSettings.waveMood || 'all', 'all'); setSelectValue(document.getElementById('oceanDiversitySelect'), oceanSettings.diversity || appSettings.waveDiversity || 'favorite', 'favorite'); setSelectValue(document.getElementById('oceanLanguageSelect'), oceanSettings.language || 'auto', 'auto'); setSelectValue(document.getElementById('oceanExplicitSelect'), oceanSettings.explicit || 'auto', 'auto'); const knownToggle = document.getElementById('oceanSkipKnownToggle'); if (knownToggle) knownToggle.checked = Boolean(oceanSettings.skipKnown); const first = document.getElementById('oceanFirstRun'); if (first) first.hidden = true; }
  const originalOceanSyncControls = oceanSyncControls;
  oceanSyncControls = function () { originalOceanSyncControls(); syncOceanExtraControls(); };
  function refreshOceanQueue() { restartOceanWithSettings(0); }
  function createOceanExtraSettings() {
    const panel = document.getElementById('oceanPanel'); if (!panel || document.getElementById('oceanExtraToggle')) return;
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.id = 'oceanExtraToggle'; toggle.className = 'ocean-extra-toggle'; toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', 'oceanExtraSettings'); toggle.innerHTML = '<span class="ocean-extra-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/></svg></span><span class="ocean-extra-label"><strong>Дополнительные настройки</strong><small>Настроение, язык и параметры потока</small></span><span class="ocean-extra-chevron" aria-hidden="true"></span>';
    const extra = document.createElement('div'); extra.id = 'oceanExtraSettings'; extra.className = 'ocean-extra-settings'; extra.hidden = true;
    extra.innerHTML = '<div class="ocean-extra-grid">' + selectField('oceanMoodSelect', 'Настроение', prefOptions('waveMood', [['all', 'Любое'], ['calm', 'Спокойное'], ['active', 'Активное'], ['sad', 'Грустное']])) + selectField('oceanDiversitySelect', 'Подбор', [['favorite', 'Знакомое'], ['discover', 'Новое']]) + selectField('oceanLanguageSelect', 'Язык', [['auto', 'По вкусу'], ['any', 'Любой'], ['ru', 'Русский'], ['en', 'Иностранный'], ['without-words', 'Без слов']]) + selectField('oceanExplicitSelect', 'Откровенные тексты', [['auto', 'По вкусу'], ['allow', 'Можно'], ['block', 'Не надо']]) + '</div><label class="ocean-extra-known-toggle"><span><strong>Не включать уже известные треки</strong><small>Океан будет пропускать прослушанные треки, лайки и треки из ваших плейлистов во всех пресетах.</small></span><input type="checkbox" id="oceanSkipKnownToggle"></label><div id="oceanExtraSliders"></div>';
    panel.appendChild(toggle); panel.appendChild(extra);
    const sliders = document.getElementById('oceanSliders'); const slidersHost = document.getElementById('oceanExtraSliders');
    if (sliders && slidersHost) { Array.from(sliders.querySelectorAll('label')).forEach(function (label) { if (label.querySelector('select')) label.remove(); }); const heading = sliders.querySelector('h4'); if (heading) heading.textContent = 'Параметры потока'; const text = sliders.querySelector('p'); if (text) text.textContent = 'Изменения сразу перезапустят океан с новыми настройками.'; slidersHost.appendChild(sliders); }
    function setOpen(open) { extra.hidden = !open; toggle.setAttribute('aria-expanded', String(open)); toggle.classList.toggle('open', open); panel.classList.toggle('ocean-extra-open', open); const win = document.getElementById('waveWindow'); if (win) win.classList.toggle('ocean-extra-open', open); if (open) syncOceanExtraControls(); }
    toggle.addEventListener('click', function () { setOpen(extra.hidden); });
    const oldSettings = document.getElementById('waveSettingsOpen'); if (oldSettings) { const clone = oldSettings.cloneNode(true); oldSettings.replaceWith(clone); clone.addEventListener('click', function () { setOpen(true); panel.scrollIntoView({ behavior: 'smooth', block: 'center' }); }); }
    document.getElementById('oceanMoodSelect').addEventListener('change', function (event) { oceanSettings.mood = event.target.value; appSettings.waveMood = event.target.value; try { localStorage.removeItem('waveSettingsApplied'); } catch (error) {} oceanSave(); applyAppSettings(); syncOceanExtraControls(); refreshOceanQueue(); });
    document.getElementById('oceanDiversitySelect').addEventListener('change', function (event) { oceanSettings.diversity = event.target.value; appSettings.waveDiversity = event.target.value; try { localStorage.removeItem('waveSettingsApplied'); } catch (error) {} oceanSave(); applyAppSettings(); syncOceanExtraControls(); refreshOceanQueue(); });
    document.getElementById('oceanLanguageSelect').addEventListener('change', function (event) { oceanSettings.language = event.target.value; appSettings.waveLanguage = event.target.value === 'auto' ? 'any' : event.target.value; try { localStorage.removeItem('waveSettingsApplied'); } catch (error) {} oceanSave(); applyAppSettings(); oceanSyncControls(); refreshOceanQueue(); });
    document.getElementById('oceanExplicitSelect').addEventListener('change', function (event) { oceanSettings.explicit = event.target.value; oceanSave(); oceanSyncControls(); refreshOceanQueue(); });
    document.getElementById('oceanSkipKnownToggle').addEventListener('change', function (event) { oceanSettings.skipKnown = Boolean(event.target.checked); appSettings.waveSkipKnown = oceanSettings.skipKnown; try { localStorage.removeItem('waveSettingsApplied'); localStorage.removeItem('waveReserveTracks'); localStorage.removeItem('waveReserveSettings'); } catch (error) {} oceanSave(); applyAppSettings(); syncOceanExtraControls(); refreshOceanQueue(); });
    syncOceanExtraControls();
    window.__yandexVibeOceanExtra = { setOpen: setOpen, isOpen: function () { return !extra.hidden; } };
  }
  createOceanExtraSettings();
})();
