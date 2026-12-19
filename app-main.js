const { app, BrowserWindow, ipcMain, safeStorage, shell, net: electronNet, session } = require('electron');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { spawn } = require('child_process');
const net = require('net');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const { Readable } = require('stream');
try { app.setPath('userData', path.join(app.getPath('appData'), 'YandexMusicNeo')); } catch (error) {}

const updateCore = require('./update-core');
const { registerPluginHandlers } = require('./plugin-core');
const UPDATE_REPO = 'xhasturx/YandexVibe';
const UPDATE_BOOTSTRAP_VERSION = 1;
let updateCheckPromise = null;
let updateInstallPromise = null;
let pendingUpdate = null;
let lastUpdateCheckAt = 0;
let lastUpdateResult = null;
let mainWindow = null;
registerPluginHandlers({ app: app, ipcMain: ipcMain, shell: shell });

function updateRoot() { return path.join(app.getPath('userData'), 'updates'); }
function updatePointerPath() { return path.join(updateRoot(), 'current.json'); }
function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { return null; }
}
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(temporary, file);
}
function currentUpdatePointer() {
  const pointer = readJsonFile(updatePointerPath());
  if (!pointer) return null;
  try { return updateCore.validatePointer(pointer); } catch (error) { return null; }
}
function effectiveAppVersion() {
  return process.env.YANDEXVIBE_OVERLAY_VERSION || app.getVersion();
}
function bundledFilePath(file) {
  let result = path.join(__dirname, file);
  if (file === 'asr_align.py' && result.indexOf('app.asar') !== -1) {
    result = result.replace('app.asar', 'app.asar.unpacked');
  }
  return result;
}
function effectiveFilePath(file) {
  if (process.env.YANDEXVIBE_OVERLAY_DIR) {
    const overlay = path.join(process.env.YANDEXVIBE_OVERLAY_DIR, 'files', file);
    if (fs.existsSync(overlay)) return overlay;
  }
  return bundledFilePath(file);
}
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function currentUpdateHashes() {
  const pointer = currentUpdatePointer();
  if (pointer && pointer.version === effectiveAppVersion()) {
    const hashes = {};
    pointer.files.forEach(function (entry) { hashes[entry.path] = entry.sha256; });
    return hashes;
  }
  const hashes = {};
  updateCore.UPDATE_FILES.forEach(function (file) { hashes[file] = sha256File(effectiveFilePath(file)); });
  return hashes;
}
function sendUpdateProgress(payload) {
  BrowserWindow.getAllWindows().forEach(function (window) {
    if (!window.isDestroyed()) window.webContents.send('ym:update:progress', payload);
  });
}
function isAllowedUpdateUrl(value) {
  try {
    const url = new URL(value);
    const hosts = ['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
    return url.protocol === 'https:' && (hosts.indexOf(url.hostname) !== -1 || url.hostname.endsWith('.githubusercontent.com'));
  } catch (error) { return false; }
}
function httpsBuffer(url, options, redirects) {
  const opts = options || {};
  const left = redirects === undefined ? 5 : redirects;
  return new Promise(function (resolve, reject) {
    if (!isAllowedUpdateUrl(url)) { reject(new Error('Недопустимый адрес обновления')); return; }
    const request = https.get(url, { headers: opts.headers || {} }, function (response) {
      const status = response.statusCode || 0;
      if ([301, 302, 307, 308].indexOf(status) !== -1 && response.headers.location) {
        response.resume();
        if (left <= 0) { reject(new Error('Слишком много перенаправлений при проверке обновления')); return; }
        resolve(httpsBuffer(new URL(response.headers.location, url).href, opts, left - 1));
        return;
      }
      if (status !== 200) {
        response.resume();
        const error = new Error(status === 403 ? 'GitHub временно ограничил проверку обновлений. Попробуйте позже.' : 'GitHub вернул ошибку ' + status + ' при проверке обновления');
        error.status = status;
        reject(error);
        return;
      }
      const chunks = [];
      let total = 0;
      const maxBytes = opts.maxBytes || 1024 * 1024;
      response.on('data', function (chunk) {
        total += chunk.length;
        if (total > maxBytes) {
          request.destroy(new Error('Ответ GitHub слишком большой'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', function () { resolve(Buffer.concat(chunks)); });
      response.on('error', reject);
    });
    request.setTimeout(opts.timeout || 20000, function () {
      request.destroy(new Error('Проверка обновления заняла слишком много времени'));
    });
    request.on('error', reject);
  });
}
async function fetchUpdateJson(url) {
  const body = await httpsBuffer(url, {
    maxBytes: 1024 * 1024,
    timeout: 20000,
    headers: {
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'YandexVibe/' + effectiveAppVersion(),
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
  return JSON.parse(body.toString('utf8'));
}
function downloadUpdateFileOnce(url, destination, entry, onProgress, redirects) {
  const left = redirects === undefined ? 5 : redirects;
  return new Promise(function (resolve, reject) {
    if (!isAllowedUpdateUrl(url)) { reject(new Error('Недопустимый адрес файла обновления')); return; }
    const request = https.get(url, { headers: { 'User-Agent': 'YandexVibe/' + effectiveAppVersion() } }, function (response) {
      const status = response.statusCode || 0;
      if ([301, 302, 307, 308].indexOf(status) !== -1 && response.headers.location) {
        response.resume();
        if (left <= 0) { reject(new Error('Слишком много перенаправлений при загрузке обновления')); return; }
        resolve(downloadUpdateFileOnce(new URL(response.headers.location, url).href, destination, entry, onProgress, left - 1));
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error('GitHub вернул ошибку ' + status + ' при загрузке ' + entry.path));
        return;
      }
      const hash = crypto.createHash('sha256');
      const stream = fs.createWriteStream(destination);
      let received = 0;
      let settled = false;
      function fail(error) {
        if (settled) return;
        settled = true;
        stream.destroy();
        try { fs.unlinkSync(destination); } catch (unlinkError) {}
        reject(error);
      }
      response.on('data', function (chunk) {
        received += chunk.length;
        if (received > entry.size) {
          request.destroy(new Error('Файл обновления больше ожидаемого размера'));
          return;
        }
        hash.update(chunk);
        if (onProgress) onProgress(received);
      });
      response.pipe(stream);
      response.on('error', fail);
      stream.on('error', fail);
      stream.on('finish', function () {
        if (settled) return;
        if (received !== entry.size || hash.digest('hex') !== entry.sha256) {
          fail(new Error('Проверка файла ' + entry.path + ' не пройдена'));
          return;
        }
        settled = true;
        resolve();
      });
    });
    request.setTimeout(60000, function () {
      request.destroy(new Error('Загрузка обновления заняла слишком много времени'));
    });
    request.on('error', function (error) {
      try { fs.unlinkSync(destination); } catch (unlinkError) {}
      reject(error);
    });
  });
}
async function downloadUpdateFile(url, destination, entry, onProgress) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await downloadUpdateFileOnce(url, destination, entry, onProgress);
      return;
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise(function (resolve) { setTimeout(resolve, 800); });
    }
  }
  throw lastError;
}
async function checkForUpdatesInternal() {
  const currentVersion = effectiveAppVersion();
  const release = await fetchUpdateJson('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest');
  const tag = String(release && release.tag_name || '');
  const version = tag.replace(/^v/, '');
  const releaseUrl = String(release && release.html_url || '');
  if (!updateCore.isVersion(version) || releaseUrl.indexOf('https://github.com/' + UPDATE_REPO + '/releases/') !== 0) {
    throw new Error('GitHub вернул некорректную информацию о релизе');
  }
  if (updateCore.compareVersions(version, currentVersion) <= 0) {
    pendingUpdate = null;
    return { ok: true, currentVersion: currentVersion, latestVersion: version, updateAvailable: false, releaseUrl: releaseUrl };
  }
  const assets = {};
  (Array.isArray(release.assets) ? release.assets : []).forEach(function (asset) {
    if (asset && asset.name && isAllowedUpdateUrl(asset.browser_download_url)) assets[asset.name] = asset;
  });
  const notes = String(release.body || '').slice(0, 6000);
  const baseResult = {
    ok: true,
    currentVersion: currentVersion,
    latestVersion: version,
    updateAvailable: true,
    releaseUrl: releaseUrl,
    publishedAt: release.published_at || null,
    notes: notes
  };
  const rawBase = 'https://raw.githubusercontent.com/' + UPDATE_REPO + '/' + tag + '/';
  const manifestOptions = {
    version: version,
    bootstrapVersion: UPDATE_BOOTSTRAP_VERSION,
    electronMajor: String(process.versions.electron || '').split('.')[0]
  };
  let manifest = null;
  let downloadUrls = {};
  try {
    const body = await httpsBuffer(rawBase + 'update-manifest.json', {
      maxBytes: 256 * 1024,
      timeout: 20000,
      headers: { 'User-Agent': 'YandexVibe/' + currentVersion }
    });
    manifest = updateCore.validateManifest(JSON.parse(body.toString('utf8')), manifestOptions);
    manifest.files.forEach(function (entry) { downloadUrls[entry.path] = rawBase + entry.path; });
  } catch (rawError) {
    if (String(rawError && rawError.message || '').indexOf('полная версия') !== -1) {
      pendingUpdate = null;
      return Object.assign({}, baseResult, { fullUpdateRequired: true, changedCount: 0, downloadSize: 0 });
    }
    const manifestAsset = assets['update-manifest.json'];
    if (!manifestAsset) {
      pendingUpdate = null;
      return Object.assign({}, baseResult, { fullUpdateRequired: true, changedCount: 0, downloadSize: 0 });
    }
    try {
      const body = await httpsBuffer(manifestAsset.browser_download_url, {
        maxBytes: 256 * 1024,
        timeout: 20000,
        headers: { 'User-Agent': 'YandexVibe/' + currentVersion }
      });
      manifest = updateCore.validateManifest(JSON.parse(body.toString('utf8')), manifestOptions);
      manifest.files.forEach(function (entry) {
        if (assets[entry.asset]) downloadUrls[entry.path] = assets[entry.asset].browser_download_url;
      });
    } catch (assetError) {
      if (String(assetError && assetError.message || '').indexOf('полная версия') !== -1) {
        pendingUpdate = null;
        return Object.assign({}, baseResult, { fullUpdateRequired: true, changedCount: 0, downloadSize: 0 });
      }
      throw assetError;
    }
  }
  const hashes = currentUpdateHashes();
  const changed = manifest.files.filter(function (entry) { return hashes[entry.path] !== entry.sha256; });
  for (const entry of changed) {
    if (!downloadUrls[entry.path]) throw new Error('Не найден файл обновления ' + entry.path);
  }
  pendingUpdate = {
    version: version,
    manifest: manifest,
    downloadUrls: downloadUrls,
    changed: changed,
    releaseUrl: releaseUrl,
    notes: notes,
    checkedAt: Date.now()
  };
  return Object.assign({}, baseResult, {
    fullUpdateRequired: false,
    changedCount: changed.length,
    changedFiles: changed.map(function (entry) { return entry.path; }),
    downloadSize: changed.reduce(function (sum, entry) { return sum + entry.size; }, 0)
  });
}
async function checkForUpdates() {
  if (updateCheckPromise) return updateCheckPromise;
  if (lastUpdateResult && Date.now() - lastUpdateCheckAt < 60000) return lastUpdateResult;
  updateCheckPromise = checkForUpdatesInternal().then(function (result) {
    lastUpdateResult = result;
    lastUpdateCheckAt = Date.now();
    return result;
  }).catch(function (error) {
    return { ok: false, currentVersion: effectiveAppVersion(), message: String(error && error.message || 'Не удалось проверить обновление') };
  }).finally(function () { updateCheckPromise = null; });
  return updateCheckPromise;
}
function cleanupOldUpdateVersions(keep) {
  const versionsDir = path.join(updateRoot(), 'versions');
  let names = [];
  try { names = fs.readdirSync(versionsDir); } catch (error) { return; }
  names.forEach(function (name) {
    if (keep.indexOf(name) !== -1) return;
    try { fs.rmSync(path.join(versionsDir, name), { recursive: true, force: true }); } catch (error) {}
  });
}
async function installUpdateInternal() {
  if (!app.isPackaged) throw new Error('Обновление доступно в установленной версии приложения');
  if (!pendingUpdate || Date.now() - pendingUpdate.checkedAt > 30 * 60 * 1000) {
    lastUpdateResult = null;
    lastUpdateCheckAt = 0;
    const result = await checkForUpdates();
    if (!result.ok) throw new Error(result.message || 'Не удалось проверить обновление');
    if (!result.updateAvailable) throw new Error('Новая версия уже установлена');
    if (result.fullUpdateRequired) throw new Error('Для этого обновления нужна полная версия приложения');
  }
  const update = pendingUpdate;
  const root = updateRoot();
  const staging = path.join(root, 'staging-' + update.version + '-' + Date.now());
  const stagingFiles = path.join(staging, 'files');
  const stagingDownloads = path.join(staging, 'downloads');
  fs.mkdirSync(stagingFiles, { recursive: true });
  fs.mkdirSync(stagingDownloads, { recursive: true });
  try {
    sendUpdateProgress({ phase: 'prepare', percent: 2, message: 'Готовлю обновление ' + update.version });
    updateCore.UPDATE_FILES.forEach(function (file) {
      fs.copyFileSync(effectiveFilePath(file), path.join(stagingFiles, file));
    });
    const totalSize = update.changed.reduce(function (sum, entry) { return sum + entry.size; }, 0);
    let completedSize = 0;
    for (const entry of update.changed) {
      const temporary = path.join(stagingDownloads, entry.asset + '.part');
      sendUpdateProgress({
        phase: 'download',
        percent: totalSize ? Math.round(5 + completedSize * 85 / totalSize) : 90,
        message: 'Скачиваю ' + entry.path,
        file: entry.path
      });
      await downloadUpdateFile(update.downloadUrls[entry.path], temporary, entry, function (received) {
        sendUpdateProgress({
          phase: 'download',
          percent: totalSize ? Math.min(90, Math.round(5 + (completedSize + received) * 85 / totalSize)) : 90,
          message: 'Скачиваю ' + entry.path,
          file: entry.path
        });
      });
      fs.renameSync(temporary, path.join(stagingFiles, entry.path));
      completedSize += entry.size;
    }
    sendUpdateProgress({ phase: 'verify', percent: 94, message: 'Проверяю файлы обновления' });
    for (const entry of update.manifest.files) {
      const file = path.join(stagingFiles, entry.path);
      if (fs.statSync(file).size !== entry.size || sha256File(file) !== entry.sha256) {
        throw new Error('Проверка файла ' + entry.path + ' не пройдена');
      }
    }
    fs.rmSync(stagingDownloads, { recursive: true, force: true });
    writeJsonAtomic(path.join(staging, 'update.json'), {
      version: update.version,
      files: update.manifest.files,
      installedAt: new Date().toISOString()
    });
    const versionsDir = path.join(root, 'versions');
    fs.mkdirSync(versionsDir, { recursive: true });
    const finalDir = path.join(versionsDir, update.version);
    if (fs.existsSync(finalDir)) {
      let valid = true;
      try {
        for (const entry of update.manifest.files) {
          const file = path.join(finalDir, 'files', entry.path);
          if (fs.statSync(file).size !== entry.size || sha256File(file) !== entry.sha256) valid = false;
        }
      } catch (error) { valid = false; }
      if (valid) {
        fs.rmSync(staging, { recursive: true, force: true });
      } else {
        fs.renameSync(finalDir, finalDir + '.invalid-' + Date.now());
        fs.renameSync(staging, finalDir);
      }
    } else {
      fs.renameSync(staging, finalDir);
    }
    const pointer = currentUpdatePointer();
    const previous = pointer && pointer.version === effectiveAppVersion() ? { version: pointer.version, files: pointer.files } : null;
    writeJsonAtomic(updatePointerPath(), {
      version: update.version,
      files: update.manifest.files,
      previous: previous,
      pending: true,
      attempts: 0,
      installedAt: new Date().toISOString()
    });
    cleanupOldUpdateVersions([update.version].concat(previous ? [previous.version] : []));
    pendingUpdate = null;
    lastUpdateResult = null;
    lastUpdateCheckAt = 0;
    sendUpdateProgress({ phase: 'restart', percent: 100, message: 'Обновление готово. Перезапускаю приложение.' });
    setTimeout(function () {
      app.relaunch();
      app.exit(0);
    }, 800);
    return { ok: true, version: update.version, restarting: true };
  } catch (error) {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch (cleanupError) {}
    throw error;
  }
}
async function installUpdate() {
  if (updateInstallPromise) return updateInstallPromise;
  updateInstallPromise = installUpdateInternal().catch(function (error) {
    sendUpdateProgress({ phase: 'error', percent: 0, message: String(error && error.message || 'Не удалось установить обновление') });
    return { ok: false, message: String(error && error.message || 'Не удалось установить обновление') };
  }).finally(function () { updateInstallPromise = null; });
  return updateInstallPromise;
}
function markUpdateHealthy() {
  const pointer = currentUpdatePointer();
  if (!pointer || pointer.version !== process.env.YANDEXVIBE_OVERLAY_VERSION || !pointer.pending) return;
  pointer.pending = false;
  pointer.attempts = 0;
  pointer.healthyAt = new Date().toISOString();
  try { writeJsonAtomic(updatePointerPath(), pointer); } catch (error) {}
}


const DISCORD_CLIENT_ID = '1583064914421882913';
let discordSocket = null;
let discordReady = false;
let discordConnecting = false;
let discordActivity = null;
let discordBuffer = Buffer.alloc(0);
let discordNonce = 0;
let discordReconnectTimer = null;
let discordSendTimer = null;
let discordLastSentAt = 0;
let discordLastPayload = '';

function discordFrame(opcode, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const frame = Buffer.alloc(8 + body.length);
  frame.writeInt32LE(opcode, 0);
  frame.writeInt32LE(body.length, 4);
  body.copy(frame, 8);
  return frame;
}
function notifyDiscordStatus() {
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) window.webContents.send('ym:discord:status', { connected: discordReady });
  });
}
function scheduleDiscordReconnect() {
  if (discordReconnectTimer || !discordActivity) return;
  discordReconnectTimer = setTimeout(() => {
    discordReconnectTimer = null;
    if (discordActivity) connectDiscord(0);
  }, 15000);
}
function sendDiscordActivityNow() {
  if (!discordSocket || !discordReady) return false;
  const payload = JSON.stringify(discordActivity);
  if (payload === discordLastPayload) return true;
  discordLastPayload = payload;
  discordLastSentAt = Date.now();
  discordSocket.write(discordFrame(1, {
    cmd: 'SET_ACTIVITY',
    args: { pid: process.pid, activity: discordActivity },
    nonce: String(++discordNonce)
  }));
  return true;
}
function queueDiscordActivity() {
  if (!discordReady) {
    if (discordActivity) connectDiscord(0);
    return;
  }
  const wait = 2000 - (Date.now() - discordLastSentAt);
  if (wait > 0) {
    if (discordSendTimer) clearTimeout(discordSendTimer);
    discordSendTimer = setTimeout(() => {
      discordSendTimer = null;
      sendDiscordActivityNow();
    }, wait);
    return;
  }
  sendDiscordActivityNow();
}
function handleDiscordData(chunk) {
  discordBuffer = Buffer.concat([discordBuffer, chunk]);
  while (discordBuffer.length >= 8) {
    const length = discordBuffer.readInt32LE(4);
    if (length < 0 || length > 1048576) {
      if (discordSocket) discordSocket.destroy();
      return;
    }
    if (discordBuffer.length < 8 + length) return;
    const body = discordBuffer.slice(8, 8 + length).toString('utf8');
    discordBuffer = discordBuffer.slice(8 + length);
    try {
      const message = JSON.parse(body);
      if (message.evt === 'READY') {
        discordReady = true;
        discordConnecting = false;
        discordLastPayload = '';
        notifyDiscordStatus();
        queueDiscordActivity();
      }
    } catch (error) {}
  }
}
function connectDiscord(index) {
  if (discordSocket || discordConnecting) return;
  if (index > 9) {
    scheduleDiscordReconnect();
    return;
  }
  discordConnecting = true;
  const slash = String.fromCharCode(92);
  const pipePath = slash + slash + '?' + slash + 'pipe' + slash + 'discord-ipc-' + index;
  const socket = net.createConnection(pipePath);
  discordSocket = socket;
  let connected = false;
  let settled = false;
  socket.on('connect', () => {
    connected = true;
    discordConnecting = false;
    discordBuffer = Buffer.alloc(0);
    socket.write(discordFrame(0, { v: 1, client_id: DISCORD_CLIENT_ID }));
  });
  socket.on('data', handleDiscordData);
  const onGone = () => {
    if (settled) return;
    settled = true;
    if (discordSocket === socket) discordSocket = null;
    discordReady = false;
    discordConnecting = false;
    discordLastPayload = '';
    notifyDiscordStatus();
    if (!connected && index < 9) {
      connectDiscord(index + 1);
      return;
    }
    scheduleDiscordReconnect();
  };
  socket.on('error', onGone);
  socket.on('close', onGone);
}
function cleanDiscordText(value, fallback, limit) {
  const text = String(value || '').trim();
  return (text || fallback).slice(0, limit || 128);
}
function setDiscordPresence(payload) {
  if (!payload || !payload.title) return clearDiscordPresence();
  const duration = Math.max(0, Number(payload.duration) || 0);
  const rawPosition = Math.max(0, Number(payload.position) || 0);
  const position = duration > 0 ? Math.min(duration, rawPosition) : rawPosition;
  const playing = Boolean(payload.playing);
  const activity = {
    type: 2,
    details: cleanDiscordText(payload.title, 'Яндекс Музыка'),
    state: cleanDiscordText(payload.artist, 'Яндекс Музыка', 110) + (playing ? '' : ' • на паузе'),
    instance: false
  };
  if (playing && duration > 0) {
    const start = Date.now() - position * 1000;
    activity.timestamps = { start: Math.round(start), end: Math.round(start + duration * 1000) };
  }
  if (typeof payload.cover === 'string' && payload.cover.indexOf('https://') === 0) {
    activity.assets = {
      large_image: payload.cover,
      large_text: cleanDiscordText(payload.album, 'Яндекс Музыка')
    };
  }
  if (payload.trackId) {
    activity.buttons = [{
      label: 'Открыть в Яндекс Музыке',
      url: 'https://music.yandex.ru/track/' + encodeURIComponent(String(payload.trackId))
    }];
  }
  discordActivity = activity;
  queueDiscordActivity();
  return { connected: discordReady };
}
function clearDiscordPresence() {
  discordActivity = null;
  if (discordReady) queueDiscordActivity();
  return { connected: discordReady };
}
ipcMain.handle('ym:discord:update', async (event, payload) => setDiscordPresence(payload));
ipcMain.handle('ym:discord:clear', async () => clearDiscordPresence());
app.on('before-quit', () => {
  if (discordReconnectTimer) clearTimeout(discordReconnectTimer);
  if (discordSendTimer) clearTimeout(discordSendTimer);
  if (discordSocket && discordReady) {
    try {
      discordSocket.write(discordFrame(1, {
        cmd: 'SET_ACTIVITY',
        args: { pid: process.pid, activity: null },
        nonce: String(++discordNonce)
      }));
      discordSocket.end();
    } catch (error) {}
  } else if (discordSocket) {
    discordSocket.destroy();
  }
});

function authDirectory() {
  return path.join(app.getPath('appData'), 'YandexMusicNeo');
}

function authFilePath() {
  return path.join(authDirectory(), 'auth.json');
}

function readStoredAuth() {
  try {
    const raw = fs.readFileSync(authFilePath(), 'utf8');
    const data = JSON.parse(raw);
    let token = '';
    if (data.encryptedToken && safeStorage.isEncryptionAvailable()) {
      token = safeStorage.decryptString(Buffer.from(data.encryptedToken, 'base64'));
    } else if (data.token) {
      token = data.token;
    }
    if (!token) return null;
    return { token: token, account: data.account || null, savedAt: data.savedAt || null };
  } catch (error) {
    return null;
  }
}

function writeStoredAuth(payload) {
  if (!payload || typeof payload.token !== 'string' || !payload.token.trim()) {
    throw new Error('Не указан токен авторизации');
  }
  const directory = authDirectory();
  fs.mkdirSync(directory, { recursive: true });
  const data = {
    version: 1,
    savedAt: new Date().toISOString(),
    account: payload.account || null
  };
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Системное шифрование недоступно');
  }
  data.encryptedToken = safeStorage.encryptString(payload.token.trim()).toString('base64');
  const target = authFilePath();
  const temporary = target + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(temporary, target);
  return { saved: true, encrypted: true };
}


ipcMain.handle('ym:update:state', async () => {
  const pointer = currentUpdatePointer();
  return {
    currentVersion: effectiveAppVersion(),
    packaged: app.isPackaged,
    overlay: Boolean(process.env.YANDEXVIBE_OVERLAY_VERSION),
    previousVersion: pointer && pointer.previous ? pointer.previous.version : null,
    rolledBackFrom: pointer && pointer.rolledBackFrom ? pointer.rolledBackFrom : null
  };
});
ipcMain.handle('ym:update:check', async () => checkForUpdates());
ipcMain.handle('ym:update:install', async () => installUpdate());
ipcMain.handle('ym:update:open-release', async () => {
  const url = pendingUpdate && pendingUpdate.releaseUrl || lastUpdateResult && lastUpdateResult.releaseUrl || 'https://github.com/' + UPDATE_REPO + '/releases/latest';
  if (url.indexOf('https://github.com/' + UPDATE_REPO + '/releases/') !== 0) throw new Error('Некорректная ссылка на релиз');
  await shell.openExternal(url);
  return { opened: true };
});

ipcMain.handle('ym:auth:get', async () => readStoredAuth());
ipcMain.handle('ym:auth:set', async (event, payload) => writeStoredAuth(payload));
ipcMain.handle('ym:auth:clear', async () => {
  try { fs.unlinkSync(authFilePath()); } catch (error) {}
  return { cleared: true };
});

function apiHeaders(token) {
  return {
    Authorization: 'OAuth ' + token,
    'X-Yandex-Music-Client': 'YandexMusicAndroid/24023621',
    'Accept-Language': 'ru'
  };
}


async function apiRequest(token, requestPath, method, body) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, 8000);
  try {
    const options = { method: method || 'GET', headers: apiHeaders(token), signal: controller.signal };
    if (body) {
      options.headers['Content-Type'] = String(body).trim().charAt(0) === '{' ? 'application/json' : 'application/x-www-form-urlencoded';
      options.body = body;
    }
    const response = await fetch('https://api.music.yandex.net' + requestPath, options);
    const textValue = await response.text();
    let data = null;
    try { data = JSON.parse(textValue); } catch (error) { data = { raw: textValue }; }
    return { ok: response.ok, status: response.status, data: data };
  } finally {
    clearTimeout(timer);
  }
}

ipcMain.handle('ym:request', async (event, payload) => {
  if (!payload || typeof payload.token !== 'string' || typeof payload.path !== 'string' || payload.path.charAt(0) !== '/' || payload.path.charAt(1) === '/' || payload.path.includes('..') || payload.path.includes(String.fromCharCode(92))) {
    throw new Error('Некорректный запрос к API');
  }
  return apiRequest(payload.token, payload.path, payload.method, payload.body);
});


// stream abort guard
process.on('uncaughtException', (error) => {
  if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) return;
  console.error(error);
});
process.on('unhandledRejection', (error) => {
  if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) return;
  console.error(error);
});

let streamServer = null;
let streamPort = 0;
let streamServerPromise = null;

function ensureStreamServer() {
  if (streamServer && streamPort) return Promise.resolve(streamPort);
  if (streamServerPromise) return streamServerPromise;
  streamServerPromise = new Promise((resolve, reject) => {
    streamServer = http.createServer(async (req, res) => {
      const cors = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges'
      };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        res.end();
        return;
      }
      const controller = new AbortController();
      let clientClosed = false;
      const abortUpstream = () => {
        if (clientClosed) return;
        clientClosed = true;
        try { controller.abort(); } catch (error) {}
      };
      req.on('aborted', abortUpstream);
      req.on('error', abortUpstream);
      res.on('error', abortUpstream);
      res.on('close', () => {
        if (!res.writableEnded) abortUpstream();
      });
      try {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        if (parsed.pathname !== '/stream') {
          res.writeHead(404, cors);
          res.end();
          return;
        }
        const targetUrl = new URL(parsed.searchParams.get('u') || '');
        if (targetUrl.protocol !== 'https:' || !/(^|\.)yandex\.(net|ru)$/.test(targetUrl.hostname)) {
          res.writeHead(403, cors);
          res.end();
          return;
        }
        const headers = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
          'Accept': 'audio/*,*/*;q=0.8'
        };
        if (req.headers.range) headers.Range = req.headers.range;
        const upstream = await fetch(targetUrl, { headers: headers, signal: controller.signal, redirect: 'follow' });
        const out = Object.assign({}, cors, {
          'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
          'Cache-Control': 'no-store'
        });
        ['content-type', 'content-length', 'content-range'].forEach((name) => {
          const value = upstream.headers.get(name);
          if (value) out[name] = value;
        });
        res.writeHead(upstream.status, out);
        if (req.method === 'HEAD' || !upstream.body) {
          res.end();
          return;
        }
        const source = Readable.fromWeb(upstream.body);
        source.on('error', (error) => {
          if (clientClosed || (error && (error.name === 'AbortError' || error.code === 'ERR_STREAM_PREMATURE_CLOSE'))) {
            try { res.destroy(); } catch (destroyError) {}
            return;
          }
          try { res.destroy(error); } catch (destroyError) {}
        });
        res.on('close', () => {
          if (!res.writableEnded) {
            try { source.destroy(); } catch (error) {}
          }
        });
        source.pipe(res);
      } catch (error) {
        // stream catch guard
        if (clientClosed || (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR'))) return;
        try {
          if (!res.headersSent) res.writeHead(502, cors);
          res.end();
        } catch (responseError) {}
      }
    });
    streamServer.once('error', reject);
    streamServer.listen(0, '127.0.0.1', () => {
      streamPort = streamServer.address().port;
      resolve(streamPort);
    });
  });
  return streamServerPromise;
}

async function proxyStreamUrl(directUrl) {
  try {
    const port = await ensureStreamServer();
    return 'http://127.0.0.1:' + port + '/stream?u=' + encodeURIComponent(directUrl);
  } catch (error) {
    return directUrl;
  }
}

async function getDirectStreamUrl(token, trackId) {
  if (!token || !trackId) {
    throw new Error('Не указан трек');
  }
  const info = await apiRequest(token, '/tracks/' + encodeURIComponent(trackId) + '/download-info');
  if (!info.ok || !info.data || !Array.isArray(info.data.result) || !info.data.result.length) {
    throw new Error('Не удалось получить ссылку на аудиопоток');
  }
  const variants = info.data.result.slice().sort((a, b) => (b.bitrateInKbps || 0) - (a.bitrateInKbps || 0));
  const chosen = variants.find((item) => item.codec === 'mp3') || variants[0];
  const xmlResponse = await fetch(chosen.downloadInfoUrl, { signal: AbortSignal.timeout(15000) });
  const xml = await xmlResponse.text();
  const readTag = (name) => {
    const match = xml.match(new RegExp('<' + name + '>([^<]+)</' + name + '>'));
    return match ? match[1] : '';
  };
  const host = readTag('host');
  const pathValue = readTag('path');
  const ts = readTag('ts');
  const s = readTag('s');
  if (!host || !pathValue || !ts || !s) {
    throw new Error('Сервис вернул неполные данные аудиопотока');
  }
  const sign = crypto.createHash('md5').update('XGRlBW9FXlekgbPrRHuSiA' + pathValue.substring(1) + s).digest('hex');
  const directUrl = 'https://' + host + '/get-mp3/' + sign + '/' + ts + pathValue;
  return directUrl;
}

ipcMain.handle('ym:stream', async (event, payload) => {
  if (!payload || !payload.token || !payload.trackId) throw new Error('Не указан трек');
  return proxyStreamUrl(await getDirectStreamUrl(payload.token, payload.trackId));
});


let geniusWarmed = false;

function fetchText(url) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const request = electronNet.request({ method: 'GET', url: url, useSessionCookies: true });
    request.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    request.setHeader('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7');
    request.setHeader('Accept-Language', 'ru-RU,ru;q=0.9,en;q=0.8');
    request.setHeader('Referer', 'https://genius.com/');
    request.setHeader('Upgrade-Insecure-Requests', '1');
    const timer = setTimeout(() => {
      try { request.abort(); } catch (error) {}
      finish(reject, new Error('Genius timeout'));
    }, 20000);
    request.on('redirect', () => {
      try { request.followRedirect(); } catch (error) {}
    });
    request.on('response', (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (response.statusCode >= 200 && response.statusCode < 300) finish(resolve, text);
        else finish(reject, new Error('HTTP ' + response.statusCode));
      });
      response.on('error', (error) => finish(reject, error));
    });
    request.on('error', (error) => finish(reject, error));
    request.end();
  });
}

async function fetchGeniusTextOriginal(url) {
  try {
    return await fetchText(url);
  } catch (error) {
    if (!geniusWarmed) {
      geniusWarmed = true;
      try { await fetchText('https://genius.com/'); } catch (warmError) {}
      return fetchText(url);
    }
    throw error;
  }
}

function decodeHtml(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (match, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .split('&nbsp;').join(' ')
    .split('&amp;').join('&')
    .split('&quot;').join(String.fromCharCode(34))
    .split('&#39;').join(String.fromCharCode(39))
    .split('&apos;').join(String.fromCharCode(39))
    .split('&lt;').join('<')
    .split('&gt;').join('>');
}

function htmlToLyrics(html) {
  let source = String(html || '')
    .replace(/\u003c/gi, '<')
    .replace(/\u003e/gi, '>')
    .replace(/\\"/g, String.fromCharCode(34))
    .replace(/\\\//g, '/')
    .replace(/\\n/g, String.fromCharCode(10));
  source = source.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  const openRe = /<div\b[^>]*data-lyrics-container(?:\s*=\s*(?:"true"|'true'|true))?[^>]*>/gi;
  const parts = [];
  let openMatch;
  while ((openMatch = openRe.exec(source)) !== null) {
    let depth = 1;
    let end = source.length;
    const tagRe = /<\/?div\b[^>]*>/gi;
    tagRe.lastIndex = openRe.lastIndex;
    let tagMatch;
    while ((tagMatch = tagRe.exec(source)) !== null) {
      const tag = tagMatch[0];
      if (tag.charAt(1) === '/') {
        depth -= 1;
        if (depth === 0) { end = tagMatch.index; break; }
      } else if (!/\/>$/.test(tag)) {
        depth += 1;
      }
    }
    let segment = source.slice(openRe.lastIndex, end);
    segment = segment.replace(/<br[^>]*>/gi, String.fromCharCode(10));
    segment = segment.replace(/<\/(div|p)>/gi, String.fromCharCode(10));
    segment = segment.replace(/<[^>]*>/g, '');
    const lines = decodeHtml(segment).split(String.fromCharCode(10)).map((line) => line.trim()).filter((line) => {
      if (!line) return false;
      if (/^(embed|share|you might also like)$/i.test(line)) return false;
      if (/^<[^>]*>?$/.test(line)) return false;
      if (/^<div\b/i.test(line)) return false;
      return true;
    });
    const text = lines.join(String.fromCharCode(10)).trim();
    if (text && parts.indexOf(text) === -1) parts.push(text);
    openRe.lastIndex = Math.max(openRe.lastIndex, end);
  }
  return parts.join(String.fromCharCode(10) + String.fromCharCode(10)).trim();
}

function normalizeForSearch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/&/g, ' и ')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function cleanTitleForSearch(title) {
  return String(title || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitArtists(artist) {
  const parts = String(artist || '')
    .split(/[,/&]|\s+feat\.?\s+|\s+ft\.?\s+/i)
    .map((item) => item.trim())
    .filter(Boolean);
  return parts.length ? parts : [String(artist || '').trim()].filter(Boolean);
}

function scoreGeniusCandidate(item, title, artists) {
  const wantedTitle = normalizeForSearch(cleanTitleForSearch(title));
  const foundTitle = normalizeForSearch(cleanTitleForSearch(item.title));
  const foundArtist = normalizeForSearch(item.artist_names || (item.primary_artist && item.primary_artist.name) || '');
  let score = 0;
  if (foundTitle === wantedTitle) score += 120;
  else if (foundTitle.indexOf(wantedTitle) !== -1) score += 75;
  else if (wantedTitle.indexOf(foundTitle) !== -1 && foundTitle) score += 55;
  artists.forEach((artist) => {
    const wantedArtist = normalizeForSearch(artist);
    if (!wantedArtist) return;
    if (foundArtist === wantedArtist) score += 70;
    else if (foundArtist.indexOf(wantedArtist) !== -1) score += 55;
    else {
      wantedArtist.split(' ').forEach((token) => {
        if (token.length > 2 && foundArtist.split(' ').indexOf(token) !== -1) score += 18;
      });
    }
  });
  if (/remix|live|instrumental|karaoke|cover/.test(foundTitle) && !/remix|live|instrumental|karaoke|cover/.test(wantedTitle)) score -= 35;
  return score;
}

function slugifyGenius(value) {
  const map = { а:'a', б:'b', в:'v', г:'g', д:'d', е:'e', ё:'e', ж:'zh', з:'z', и:'i', й:'y', к:'k', л:'l', м:'m', н:'n', о:'o', п:'p', р:'r', с:'s', т:'t', у:'u', ф:'f', х:'h', ц:'ts', ч:'ch', ш:'sh', щ:'shch', ъ:'', ы:'y', ь:'', э:'e', ю:'yu', я:'ya' };
  return normalizeForSearch(value).split('').map((char) => map[char] !== undefined ? map[char] : char).join('').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

async function lyricsFromGeniusUrl(url, songId) {
  try {
    const page = await fetchGeniusText(url);
    const lyrics = htmlToLyrics(page);
    if (lyrics.length >= 80) return lyrics;
  } catch (error) {}
  if (songId) {
    try {
      const embed = await fetchGeniusText('https://genius.com/songs/' + encodeURIComponent(songId) + '/embed.js');
      const lyrics = htmlToLyrics(embed);
      if (lyrics.length >= 80) return lyrics;
    } catch (error) {}
  }
  return '';
}


function geniusTextLooksUsable(url, text) {
  if (!text || text.length < 20) return false;
  if (text.indexOf('Just a moment') !== -1 || text.indexOf('cf-challenge') !== -1 || text.indexOf('Attention Required') !== -1) return false;
  if (url.indexOf('/api/search/') !== -1) {
    try {
      const data = JSON.parse(text);
      const sections = data && data.response && Array.isArray(data.response.sections) ? data.response.sections : [];
      const hits = data && data.response && Array.isArray(data.response.hits) ? data.response.hits : [];
      return hits.length > 0 || sections.some((section) => section.hits && section.hits.length);
    } catch (error) { return false; }
  }
  if (url.indexOf('-lyrics') !== -1) return text.indexOf('data-lyrics-container') !== -1 || text.indexOf('Lyrics__Container') !== -1;
  return true;
}
function geniusHeaders() {
  return { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7', 'Accept-Language': 'ru,en;q=0.8', 'Referer': 'https://genius.com/', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'same-origin', 'Upgrade-Insecure-Requests': '1' };
}
function fetchHttpsText(url, redirects) {
  redirects = redirects || 0;
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: geniusHeaders() }, (response) => {
      if ([301, 302, 303, 307, 308].indexOf(response.statusCode) !== -1 && response.headers.location && redirects < 5) {
        response.resume();
        resolve(fetchHttpsText(new URL(response.headers.location, url).toString(), redirects + 1));
        return;
      }
      const chunks = [];
      let stream = response;
      const encoding = String(response.headers['content-encoding'] || '').toLowerCase();
      if (encoding.indexOf('gzip') !== -1) stream = response.pipe(zlib.createGunzip());
      else if (encoding.indexOf('deflate') !== -1) stream = response.pipe(zlib.createInflate());
      else if (encoding.indexOf('br') !== -1) stream = response.pipe(zlib.createBrotliDecompress());
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (response.statusCode >= 200 && response.statusCode < 300) resolve(text);
        else reject(new Error('HTTP ' + response.statusCode));
      });
      stream.on('error', reject);
    });
    request.setTimeout(12000, () => request.destroy(new Error('timeout')));
    request.on('error', reject);
  });
}

async function fetchGeniusText(url) {
  const attempts = [
    async () => {
      if (!session || !session.defaultSession || !session.defaultSession.fetch) throw new Error('session fetch unavailable');
      const response = await session.defaultSession.fetch(url, { headers: geniusHeaders(), redirect: 'follow' });
      const text = await response.text();
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return text;
    },
    () => fetchGeniusTextOriginal(url),
    () => fetchHttpsText(url)
  ];
  let lastError = null;
  let fallback = '';
  for (const attempt of attempts) {
    try {
      const text = await attempt();
      if (geniusTextLooksUsable(url, text)) return text;
      if (text && !fallback) fallback = text;
    } catch (error) { lastError = error; }
  }
  if (fallback) return fallback;
  throw lastError || new Error('Genius unavailable');
}

async function fetchGeniusLyrics(title, artist) {
  const cleanTitle = cleanTitleForSearch(title);
  const artists = splitArtists(artist);
  if (!cleanTitle) return '';
  const querySet = new Set();
  const addQuery = (value) => {
    const query = String(value || '').replace(/\s+/g, ' ').trim();
    if (query) querySet.add(query);
  };
  addQuery(artists.join(' ') + ' ' + cleanTitle);
  artists.forEach((name) => {
    addQuery(name + ' ' + cleanTitle);
    addQuery(cleanTitle + ' ' + name);
  });
  addQuery(cleanTitle);
  const candidates = new Map();
  const addCandidates = (data) => {
    const hits = [];
    const sections = data && data.response && Array.isArray(data.response.sections) ? data.response.sections : [];
    sections.forEach((section) => { (section.hits || []).forEach((hit) => hits.push(hit)); });
    const direct = data && data.response && Array.isArray(data.response.hits) ? data.response.hits : [];
    direct.forEach((hit) => hits.push(hit));
    hits.forEach((hit) => {
      const item = hit && hit.result ? hit.result : hit;
      if (!item || !item.url || !item.title) return;
      if (item.type && item.type !== 'song') return;
      if (item.url.indexOf('-lyrics') === -1) return;
      const score = scoreGeniusCandidate(item, title, artists);
      const previous = candidates.get(item.url);
      if (!previous || score > previous.score) candidates.set(item.url, { item: item, score: score });
    });
  };
  const bestScore = () => Array.from(candidates.values()).reduce((best, entry) => Math.max(best, entry.score), 0);
  const searchQuery = async (query) => {
    for (const kind of ['song', 'multi']) {
      try {
        const searchText = await fetchGeniusText('https://genius.com/api/search/' + kind + '?per_page=10&q=' + encodeURIComponent(query));
        addCandidates(JSON.parse(searchText));
      } catch (error) {}
      if (bestScore() >= 175) break;
    }
  };
  const queries = Array.from(querySet);
  if (queries.length) await searchQuery(queries[0]);
  if (bestScore() < 175 && queries.length > 1) await Promise.all(queries.slice(1).map((query) => searchQuery(query)));
  const ranked = Array.from(candidates.values()).filter((entry) => entry.score >= 70).sort((a, b) => b.score - a.score);
  for (const entry of ranked.slice(0, 5)) {
    const lyrics = await lyricsFromGeniusUrl(entry.item.url, entry.item.id);
    if (lyrics) return lyrics;
  }
  const slugSet = new Set();
  if (artists.length) {
    slugSet.add(slugifyGenius(artists.join(' ') + ' ' + cleanTitle));
    slugSet.add(slugifyGenius(artists[0] + ' ' + cleanTitle));
    slugSet.add(slugifyGenius(cleanTitle + ' ' + artists[0]));
  }
  for (const slug of slugSet) {
    if (!slug) continue;
    const lyrics = await lyricsFromGeniusUrl('https://genius.com/' + slug + '-lyrics', null);
    if (lyrics) return lyrics;
  }
  return '';
}


async function fetchLrclibLyrics(title, artist, duration) {
  const cleanTitle = cleanTitleForSearch(title);
  const artists = splitArtists(artist);
  if (!cleanTitle) return null;
  const durationParts = String(duration || '').split(':').map(Number);
  const durationSeconds = durationParts.length > 1 && durationParts.every(Number.isFinite) ? durationParts.reduce((total, part) => total * 60 + part, 0) : Number(duration) || 0;
  const urls = [];
  const seenUrl = new Set();
  const addUrl = (url) => { if (!seenUrl.has(url)) { seenUrl.add(url); urls.push(url); } };
  artists.forEach((name) => addUrl('https://lrclib.net/api/search?track_name=' + encodeURIComponent(cleanTitle) + '&artist_name=' + encodeURIComponent(name)));
  addUrl('https://lrclib.net/api/search?q=' + encodeURIComponent((artists.join(' ') + ' ' + cleanTitle).trim()));
  addUrl('https://lrclib.net/api/search?q=' + encodeURIComponent(cleanTitle));
  const candidates = new Map();
  for (const url of urls) {
    try {
      const response = await fetch(url, { headers: { 'User-Agent': 'YandexVibe/0.2 (desktop music client)', 'Accept': 'application/json' } });
      if (!response.ok) continue;
      const data = await response.json();
      (Array.isArray(data) ? data : []).forEach((item) => {
        if (!item || (!item.syncedLyrics && !item.plainLyrics)) return;
        const key = String(item.id || (item.trackName + '|' + item.artistName + '|' + item.duration));
        if (!candidates.has(key)) candidates.set(key, item);
      });
    } catch (error) {}
    if (candidates.size >= 20) break;
  }
  let best = null;
  candidates.forEach((item) => {
    const pseudo = { title: item.trackName || '', artist_names: item.artistName || '' };
    let score = scoreGeniusCandidate(pseudo, title, artists);
    if (item.instrumental) score -= 200;
    if (durationSeconds && item.duration) {
      const diff = Math.abs(Number(item.duration) - durationSeconds);
      if (diff <= 2) score += 40;
      else if (diff <= 5) score += 25;
      else if (diff <= 10) score += 10;
      else if (diff > 20) score -= 60;
    }
    if (item.syncedLyrics) score += 15;
    if (!best || score > best.score) best = { item: item, score: score };
  });
  if (!best || best.score < 110) return null;
  if (best.item.syncedLyrics) return { text: best.item.syncedLyrics, synced: true };
  if (best.item.plainLyrics) return { text: best.item.plainLyrics, synced: false };
  return null;
}

async function yandexLyrics(token, trackId, format) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const sign = crypto.createHmac('sha256', 'p93jhgh689SBReK6ghtw62').update(String(trackId) + timestamp).digest('base64');
  const requestPath = '/tracks/' + encodeURIComponent(trackId) + '/lyrics?format=' + format + '&timeStamp=' + timestamp + '&sign=' + encodeURIComponent(sign);
  const info = await apiRequest(token, requestPath);
  if (!info.ok || !info.data || !info.data.result || !info.data.result.downloadUrl) return '';
  const response = await fetch(info.data.result.downloadUrl);
  if (!response.ok) return '';
  return response.text();
}

const lyricsCache = new Map();
async function fetchShazamLyrics(title, artist) {
  const cleanTitle = cleanTitleForSearch(title);
  const artists = splitArtists(artist);
  if (!cleanTitle) return '';
  const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Accept': 'application/json', 'Accept-Language': 'ru,en;q=0.8', 'Referer': 'https://www.shazam.com/' };
  try {
    const searchUrl = 'https://www.shazam.com/services/search/v4/ru-RU/RU/web/search?term=' + encodeURIComponent(cleanTitle + ' ' + artists.join(' ')) + '&numResults=8&offset=0&types=songs';
    const searchResponse = await fetch(searchUrl, { headers: headers });
    if (!searchResponse.ok) return '';
    const searchData = await searchResponse.json();
    const hits = searchData && searchData.tracks && Array.isArray(searchData.tracks.hits) ? searchData.tracks.hits : [];
    let best = null;
    hits.forEach((hit) => {
      const track = hit && hit.track ? hit.track : null;
      if (!track || !track.key || !track.title) return;
      const score = scoreGeniusCandidate({ title: track.title, artist_names: track.subtitle || '' }, title, artists);
      if (!best || score > best.score) best = { track: track, score: score };
    });
    if (!best || best.score < 100) return '';
    const detailUrl = 'https://www.shazam.com/discovery/v5/ru-RU/RU/web/-/track/' + encodeURIComponent(best.track.key) + '?shazamapiversion=v3&video=v3';
    const detailResponse = await fetch(detailUrl, { headers: headers });
    if (!detailResponse.ok) return '';
    const detail = await detailResponse.json();
    const sections = detail && Array.isArray(detail.sections) ? detail.sections : [];
    const lyricsSection = sections.find((section) => section && section.type === 'LYRICS' && Array.isArray(section.text));
    const lyrics = lyricsSection ? lyricsSection.text.join(String.fromCharCode(10)).trim() : '';
    return lyrics.length >= 80 ? lyrics : '';
  } catch (error) { return ''; }
}
async function fetchLyricsOvh(title, artist) {
  const cleanTitle = cleanTitleForSearch(title);
  const artists = splitArtists(artist);
  if (!cleanTitle) return '';
  const names = [];
  artists.forEach((name) => { if (names.indexOf(name) === -1) names.push(name); });
  if (artist && names.indexOf(artist) === -1) names.push(artist);
  for (const name of names) {
    try {
      const response = await fetch('https://api.lyrics.ovh/v1/' + encodeURIComponent(name) + '/' + encodeURIComponent(cleanTitle), { headers: { 'Accept': 'application/json', 'User-Agent': 'YandexVibe/0.2 (desktop music client)' } });
      if (!response.ok) continue;
      const data = await response.json();
      const lyrics = String(data && data.lyrics ? data.lyrics : '').trim();
      if (lyrics.length >= 80) return lyrics;
    } catch (error) {}
  }
  return '';
}



const lyricsAlignmentCache = new Map();
const lyricsAlignmentJobs = new Map();
function hashLyricsText(text) {
  let hash = 2166136261;
  const value = String(text || '');
  for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return 'v2-' + (hash >>> 0).toString(16);
}
function formatLrcTime(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  const rest = value - minutes * 60;
  return String(minutes).padStart(2, '0') + ':' + rest.toFixed(2).padStart(5, '0');
}
function lrcStampSeconds(minutes, seconds, fraction) {
  return Number(minutes) * 60 + Number(seconds) + (fraction ? Number('0.' + fraction) : 0);
}
function transliterateRu(value) {
  const map = { 'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e', 'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'h', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch', 'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya' };
  return String(value || '').split('').map(function (ch) { return map[ch] !== undefined ? map[ch] : ch; }).join('');
}
function normalizeAlignWord(value) {
  return String(value || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, '');
}
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = [];
  let current = [];
  for (let j = 0; j <= b.length; j++) previous[j] = j;
  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    const swap = previous; previous = current; current = swap;
  }
  return previous[b.length];
}
function pairSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  let score = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  if (a.indexOf(b) === 0 || b.indexOf(a) === 0) score = Math.max(score, Math.min(a.length, b.length) >= 3 ? 0.82 : 0.55);
  if (Math.abs(a.length - b.length) <= 2 && a.slice(0, 3) === b.slice(0, 3)) score = Math.max(score, 0.68);
  return Math.max(0, Math.min(1, score));
}
function wordSimilarity(a, b) {
  const x = normalizeAlignWord(a);
  const y = normalizeAlignWord(b);
  if (!x || !y) return 0;
  function compact(value) {
    let out = '';
    for (let i = 0; i < value.length; i++) {
      if (!out || out.charAt(out.length - 1) !== value.charAt(i)) out += value.charAt(i);
    }
    return out.replace('ph', 'f').replace('ck', 'k').replace('sch', 'sh');
  }
  function skeleton(value) {
    const vowels = 'aeiouyаеиоуыэюя';
    let out = value.charAt(0);
    for (let i = 1; i < value.length; i++) {
      if (vowels.indexOf(value.charAt(i)) === -1) out += value.charAt(i);
    }
    return out;
  }
  function dice(aValue, bValue) {
    if (aValue.length < 2 || bValue.length < 2) return aValue === bValue ? 1 : 0;
    const grams = new Set();
    for (let i = 0; i < aValue.length - 1; i++) grams.add(aValue.slice(i, i + 2));
    let hits = 0;
    for (let i = 0; i < bValue.length - 1; i++) if (grams.has(bValue.slice(i, i + 2))) hits += 1;
    return 2 * hits / ((aValue.length - 1) + (bValue.length - 1));
  }
  const xs = [x, transliterateRu(x)];
  const ys = [y, transliterateRu(y)];
  let best = 0;
  xs.forEach(function (xv) {
    ys.forEach(function (yv) {
      const xc = compact(xv);
      const yc = compact(yv);
      best = Math.max(best, pairSimilarity(xv, yv), pairSimilarity(xc, yc), dice(xc, yc) * 0.96);
      if (Math.min(xc.length, yc.length) >= 3 && (xc.indexOf(yc) === 0 || yc.indexOf(xc) === 0)) best = Math.max(best, 0.9);
      const xske = skeleton(xc);
      const yske = skeleton(yc);
      if (Math.min(xske.length, yske.length) >= 3) best = Math.max(best, pairSimilarity(xske, yske) * 0.92);
    });
  });
  return Math.max(0, Math.min(1, best));
}

function alignWordWeight(word) {
  const clean = normalizeAlignWord(word);
  return Math.pow(Math.max(1, clean.length), 0.72) + 0.55;
}
function alignSequences(lyricWords, asrWords) {
  const n = lyricWords.length;
  const m = asrWords.length;
  const dp = [];
  const choice = [];
  const sims = [];
  for (let i = 0; i <= n; i++) { dp.push(new Float64Array(m + 1)); choice.push(new Int8Array(m + 1)); sims.push(new Float64Array(m + 1)); }
  for (let i = 1; i <= n; i++) { dp[i][0] = i * -0.42; choice[i][0] = 2; }
  for (let j = 1; j <= m; j++) { dp[0][j] = j * -0.22; choice[0][j] = 3; }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sim = wordSimilarity(lyricWords[i - 1], asrWords[j - 1].word);
      sims[i][j] = sim;
      const probability = Number(asrWords[j - 1].probability);
      const matchScore = sim >= 0.45 ? 1.7 * sim + 0.15 * (Number.isFinite(probability) ? probability : 0.5) : -1.1;
      const diag = dp[i - 1][j - 1] + matchScore;
      const up = dp[i - 1][j] - 0.42;
      const left = dp[i][j - 1] - 0.22;
      if (diag >= up && diag >= left) { dp[i][j] = diag; choice[i][j] = 1; }
      else if (up >= left) { dp[i][j] = up; choice[i][j] = 2; }
      else { dp[i][j] = left; choice[i][j] = 3; }
    }
  }
  const matches = new Map();
  let simSum = 0;
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && choice[i][j] === 1) {
      const sim = sims[i][j];
      if (sim >= 0.45) { matches.set(i - 1, { asrIndex: j - 1, sim: sim, start: Number(asrWords[j - 1].start) || 0, end: Number(asrWords[j - 1].end) || 0 }); simSum += sim; }
      i -= 1; j -= 1;
    } else if (i > 0 && (j === 0 || choice[i][j] === 2)) i -= 1;
    else if (j > 0) j -= 1;
    else break;
  }
  return { matches: matches, matched: matches.size, simSum: simSum };
}
function distributeWords(words, start, end) {
  const weights = words.map(alignWordWeight);
  const total = weights.reduce(function (sum, value) { return sum + value; }, 0) || 1;
  let cursor = Math.max(0, start);
  const spanTotal = Math.max(0.3, end - cursor);
  return words.map(function (word, index) {
    const span = spanTotal * weights[index] / total;
    const item = { start: cursor, end: cursor + Math.max(0.08, span * 0.92) };
    cursor += span;
    return item;
  });
}
function assignTimesFromMatches(lyricWords, matches, duration) {
  const anchors = Array.from(matches.entries()).map(function (entry) { return { index: entry[0], start: entry[1].start, end: Math.max(entry[1].end, entry[1].start + 0.08) }; }).sort(function (a, b) { return a.index - b.index; });
  if (!anchors.length) return null;
  const times = new Array(lyricWords.length);
  anchors.forEach(function (anchor) { times[anchor.index] = { start: anchor.start, end: anchor.end }; });
  let previous = null;
  let i = 0;
  while (i < lyricWords.length) {
    if (times[i]) { previous = times[i]; i += 1; continue; }
    let j = i;
    while (j < lyricWords.length && !times[j]) j += 1;
    const next = j < lyricWords.length ? times[j] : null;
    const runWords = lyricWords.slice(i, j);
    const totalWeight = runWords.map(alignWordWeight).reduce(function (sum, value) { return sum + value; }, 0) || 1;
    let startTime;
    let endTime;
    if (previous && next) { startTime = previous.end; endTime = next.start; if (endTime <= startTime) endTime = startTime + Math.max(0.3, totalWeight * 0.28); }
    else if (next) { endTime = next.start; startTime = Math.max(0, endTime - Math.max(0.3, totalWeight * 0.32)); }
    else if (previous) { startTime = previous.end; endTime = startTime + Math.max(0.3, totalWeight * 0.34); }
    else { startTime = 0; endTime = Math.max(1, totalWeight * 0.34); }
    const runTimes = distributeWords(runWords, startTime, endTime);
    runTimes.forEach(function (item, offset) { times[i + offset] = item; });
    i = j;
  }
  let previousEnd = 0;
  times.forEach(function (item) {
    if (item.start < previousEnd + 0.02) item.start = previousEnd + 0.02;
    if (item.end < item.start + 0.08) item.end = item.start + 0.08;
    if (duration && item.end > duration) item.end = Math.max(item.start + 0.08, duration);
    previousEnd = item.end;
  });
  return times;
}
function cleanAlignWords(text) {
  return String(text || '').split(/\s+/).filter(function (word) { return word && !/^<[^>]*>?$/.test(word) && !/^\[[^\]]+\]$/.test(word) && !/^<div\b/i.test(word); });
}
function parseLyricLinesForAlignment(text, synced) {
  const lines = [];
  let offset = 0;
  String(text || '').split(String.fromCharCode(13)).join('').split(String.fromCharCode(10)).forEach(function (rawLine) {
    const line = rawLine.trim();
    if (!line) return;
    const offsetMatch = line.match(/^\[offset:\s*([+-]?\d+)\]$/i);
    if (offsetMatch) { offset = Number(offsetMatch[1]) / 1000; return; }
    if (synced) {
      const stampRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
      const stamps = [];
      let match;
      while ((match = stampRe.exec(line)) !== null) stamps.push(lrcStampSeconds(match[1], match[2], match[3]) + offset);
      if (!stamps.length) return;
      const cleanText = line.replace(stampRe, '').replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
      if (!cleanText || /^\[[^\]]+\]$/.test(cleanText)) return;
      const words = cleanAlignWords(cleanText);
      if (words.length) lines.push({ text: cleanText, start: stamps[0], words: words });
      return;
    }
    if (/^\[[^\]]+\]$/.test(line)) return;
    if (/^(you might also like|embed|share)$/i.test(line)) return;
    const words = cleanAlignWords(line);
    if (words.length) lines.push({ text: line, start: null, words: words });
  });
  const words = [];
  lines.forEach(function (line) { line.words.forEach(function (word) { words.push(word); }); });
  return { lines: lines, words: words };
}
function buildEnhancedLrc(lines, times) {
  let cursor = 0;
  return lines.map(function (line) {
    const lineTimes = times.slice(cursor, cursor + line.words.length);
    cursor += line.words.length;
    const body = line.words.map(function (word, index) { return '<' + formatLrcTime(lineTimes[index].start) + '>' + word + '<' + formatLrcTime(lineTimes[index].end) + '>'; }).join(' ');
    return '[' + formatLrcTime(lineTimes[0].start) + ']' + body;
  }).join(String.fromCharCode(10));
}
function alignLyricsWithAsr(text, synced, asrWords, duration) {
  const parsed = parseLyricLinesForAlignment(text, synced);
  const cleanAsr = (asrWords || []).filter(function (word) { return word && normalizeAlignWord(word.word) && Number.isFinite(Number(word.start)) && Number.isFinite(Number(word.end)); }).map(function (word) { return { word: String(word.word), start: Number(word.start), end: Math.max(Number(word.end), Number(word.start) + 0.05), probability: Number(word.probability) }; }).sort(function (a, b) { return a.start - b.start; });
  if (!parsed.words.length || cleanAsr.length < 4) return null;
  if (synced) {
    let times = [];
    let matchedTotal = 0;
    let simTotal = 0;
    parsed.lines.forEach(function (line, lineIndex) {
      const start = Number(line.start) || 0;
      const nextStart = lineIndex + 1 < parsed.lines.length ? Number(parsed.lines[lineIndex + 1].start) : (duration || start + Math.max(2, line.words.length * 0.4));
      const windowWords = cleanAsr.filter(function (word) { return word.end >= start - 1.0 && word.start <= nextStart + 1.0; });
      const result = alignSequences(line.words, windowWords);
      let lineTimes = null;
      if (result.matched >= Math.max(1, Math.ceil(line.words.length * 0.35))) lineTimes = assignTimesFromMatches(line.words, result.matches, duration);
      if (!lineTimes) lineTimes = distributeWords(line.words, start, Math.max(start + 1, nextStart));
      matchedTotal += result.matched;
      simTotal += result.simSum;
      times = times.concat(lineTimes);
    });
    const confidence = matchedTotal / parsed.words.length;
    if (confidence < 0.22) return null;
    let previousEnd = 0;
    times.forEach(function (item) { if (item.start < previousEnd + 0.02) item.start = previousEnd + 0.02; if (item.end < item.start + 0.08) item.end = item.start + 0.08; previousEnd = item.end; });
    return { text: buildEnhancedLrc(parsed.lines, times), confidence: confidence, averageSimilarity: matchedTotal ? simTotal / matchedTotal : 0 };
  }
  const result = alignSequences(parsed.words, cleanAsr);
  const averageSimilarity = result.matched ? result.simSum / result.matched : 0;
  if (result.matched < Math.max(4, parsed.words.length * 0.30) || averageSimilarity < 0.55) return null;
  const times = assignTimesFromMatches(parsed.words, result.matches, duration);
  if (!times) return null;
  return { text: buildEnhancedLrc(parsed.lines, times), confidence: result.matched / parsed.words.length, averageSimilarity: averageSimilarity };
}

function buildWhisperLrc(words) {
  const clean = (words || []).filter(function (word) {
    if (!word || !String(word.word || '').trim()) return false;
    const probability = Number(word.probability);
    if (Number.isFinite(probability) && probability > 0 && probability < 0.005) return false;
    return Number.isFinite(Number(word.start)) && Number.isFinite(Number(word.end));
  }).map(function (word) {
    return { word: String(word.word).trim(), start: Math.max(0, Number(word.start)), end: Math.max(Number(word.end), Number(word.start) + 0.05) };
  }).sort(function (a, b) { return a.start - b.start; });
  if (clean.length < 4) return '';
  const lines = [];
  let line = [];
  function flush() { if (line.length) lines.push(line); line = []; }
  clean.forEach(function (word) {
    const previous = line[line.length - 1];
    if (previous && (word.start - previous.end > 1.4 || word.start - line[0].start > 7.5 || line.length >= 10)) flush();
    line.push(word);
    if (/[.!?…]$/.test(word.word) && line.length >= 4) flush();
  });
  flush();
  return lines.map(function (lineWords) {
    const body = lineWords.map(function (word) { return '<' + formatLrcTime(word.start) + '>' + word.word + '<' + formatLrcTime(word.end) + '>'; }).join(' ');
    return '[' + formatLrcTime(lineWords[0].start) + ']' + body;
  }).join(String.fromCharCode(10));
}
function alignmentCacheDir() {
  const dir = path.join(app.getPath('userData'), 'lyrics-align-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
async function downloadAudioForAlignment(token, trackId) {
  const dir = alignmentCacheDir();
  const safeId = String(trackId).replace(/[^a-z0-9_-]/gi, '_');
  const file = path.join(dir, safeId + '.mp3');
  if (fs.existsSync(file) && fs.statSync(file).size > 100000) return file;
  const direct = await getDirectStreamUrl(token, trackId);
  const response = await fetch(direct, { headers: { 'User-Agent': 'YandexVibe/0.2 (desktop music client)' } });
  if (!response.ok) throw new Error('Не удалось скачать аудио для синхронизации');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 100000) throw new Error('Аудио для синхронизации слишком маленькое');
  fs.writeFileSync(file, buffer);
  return file;
}
function asrScriptPath() {
  return effectiveFilePath('asr_align.py');
}
function runProcess(command, args, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(function () { try { child.kill(); } catch (error) {} reject(new Error('ASR timeout')); }, timeoutMs);
    child.stdout.on('data', function (data) { stdout += data; });
    child.stderr.on('data', function (data) { stderr += data; if (stderr.length > 8000) stderr = stderr.slice(-8000); });
    child.on('error', function (error) { clearTimeout(timer); reject(error); });
    child.on('close', function (code) { clearTimeout(timer); if (code === 0) resolve({ stdout: stdout, stderr: stderr }); else reject(new Error('ASR failed ' + code + ': ' + stderr.slice(-1200))); });
  });
}
function detectLyricsLanguage(text) {
  const value = String(text || '');
  const cyr = (value.match(/[а-яё]/gi) || []).length;
  const lat = (value.match(/[a-z]/gi) || []).length;
  if (cyr > 20 && cyr >= lat * 0.35) return 'ru';
  if (lat > 20 && cyr < 10) return 'en';
  return 'auto';
}

async function runWhisperTranscription(audioFile, language) {
  const dir = alignmentCacheDir();
  const model = process.env.YANDEXVIBE_ASR_MODEL || 'auto';
  const size = fs.existsSync(audioFile) ? fs.statSync(audioFile).size : 0;
  const outFile = path.join(dir, 'asr-v4-' + model + '-' + (language || 'auto') + '-' + hashLyricsText(audioFile + ':' + size) + '.json');
  if (fs.existsSync(outFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      if (cached && Array.isArray(cached.words) && cached.words.length) return { words: cached.words, language: cached.language || language || 'auto', duration: cached.duration || 0 };
    } catch (error) {}
  }
  const script = asrScriptPath();
  const candidates = [];
  if (process.env.YANDEXVIBE_PYTHON) candidates.push([process.env.YANDEXVIBE_PYTHON, []]);
  candidates.push(['python', []], ['py', ['-3']], ['C:/Users/user/AppData/Local/Programs/Python/Python311/python.exe', []]);
  let lastError = null;
  for (const candidate of candidates) {
    try {
      await runProcess(candidate[0], candidate[1].concat([script, audioFile, outFile, model, language || 'auto']), 600000);
      const data = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      return { words: data.words || [], language: data.language || language || 'auto', duration: data.duration || 0 };
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error('ASR unavailable');
}
async function runWhisperAsr(audioFile, language) {
  const transcription = await runWhisperTranscription(audioFile, language);
  return transcription.words;
}

async function alignExternalLyrics(payload, result) {
  const key = String(payload.trackId) + ':' + hashLyricsText(result.text);
  if (lyricsAlignmentCache.has(key)) return lyricsAlignmentCache.get(key);
  if (lyricsAlignmentJobs.has(key)) return lyricsAlignmentJobs.get(key);
  const job = (async function () {
    const audioFile = await downloadAudioForAlignment(payload.token, payload.trackId);
    const asrWords = await runWhisperAsr(audioFile, detectLyricsLanguage(result.text));
    const aligned = alignLyricsWithAsr(result.text, Boolean(result.synced), asrWords, Number(payload.duration) || 0);
    if (!aligned) return null;
    const enhanced = { text: aligned.text, source: result.source, synced: true, wordSynced: true, aligned: true, confidence: aligned.confidence };
    lyricsAlignmentCache.set(key, enhanced);
    return enhanced;
  })();
  lyricsAlignmentJobs.set(key, job);
  try { return await job; } finally { lyricsAlignmentJobs.delete(key); }
}
function shouldAlignLyrics(result) {
  if (!result || !result.text || result.wordSynced) return false;
  if (result.source === 'yandex' && result.synced) return false;
  return ['lrclib', 'genius', 'shazam', 'lyricsovh', 'yandex'].indexOf(result.source) !== -1;
}
function scheduleLyricsAlignment(event, payload, result, cacheKey) {
  const alignKey = String(payload.trackId) + ':' + hashLyricsText(result.text);
  const cached = lyricsAlignmentCache.get(alignKey);
  if (cached) { lyricsCache.set(cacheKey, cached); return cached; }
  alignExternalLyrics(payload, result).then(function (enhanced) {
    if (enhanced) {
      lyricsCache.set(cacheKey, enhanced);
      if (event.sender && !event.sender.isDestroyed()) event.sender.send('ym:lyrics:aligned', { trackId: payload.trackId, text: enhanced.text, source: enhanced.source, synced: true, wordSynced: true });
    } else if (event.sender && !event.sender.isDestroyed()) event.sender.send('ym:lyrics:aligned', { trackId: payload.trackId, failed: true });
  }).catch(function () {
    if (event.sender && !event.sender.isDestroyed()) event.sender.send('ym:lyrics:aligned', { trackId: payload.trackId, failed: true });
  });
  return Object.assign({}, result, { aligning: true });
}

function withLyricsTimeout(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms))
  ]);
}

ipcMain.handle('ym:lyrics', async (event, payload) => {
  if (!payload || !payload.token || !payload.trackId) throw new Error('Не указан трек');
  const cacheKey = [String(payload.title || '').toLowerCase(), String(payload.artist || '').toLowerCase(), Math.round(Number(payload.duration) || 0)].join('|');
  if (lyricsCache.has(cacheKey)) {
    const cachedResult = lyricsCache.get(cacheKey);
    if (shouldAlignLyrics(cachedResult)) return scheduleLyricsAlignment(event, payload, cachedResult, cacheKey);
    return cachedResult;
  }
  const remember = (result) => {
    lyricsCache.set(cacheKey, result);
    if (shouldAlignLyrics(result)) return scheduleLyricsAlignment(event, payload, result, cacheKey);
    return result;
  };
  const externalPromise = Promise.all([
    withLyricsTimeout(fetchLrclibLyrics(payload.title, payload.artist, payload.duration), 7000, null),
    withLyricsTimeout(yandexLyrics(payload.token, payload.trackId, 'TEXT'), 5000, ''),
    withLyricsTimeout(fetchGeniusLyrics(payload.title, payload.artist), 12000, ''),
    withLyricsTimeout(fetchShazamLyrics(payload.title, payload.artist), 6000, ''),
    withLyricsTimeout(fetchLyricsOvh(payload.title, payload.artist), 6000, '')
  ]);
  const lrc = await withLyricsTimeout(yandexLyrics(payload.token, payload.trackId, 'LRC'), 5000, '');
  if (lrc && lrc.indexOf('[') !== -1 && lrc.indexOf(':') !== -1) return remember({ text: lrc, source: 'yandex', synced: true });
  const results = await externalPromise;
  const lrcLib = results[0];
  const plain = results[1];
  const genius = results[2];
  const shazam = results[3];
  const lyricsOvh = results[4];
  if (lrcLib && lrcLib.synced) return remember({ text: lrcLib.text, source: 'lrclib', synced: true });
  if (plain && plain.trim()) return remember({ text: plain, source: 'yandex', synced: false });
  if (genius && genius.trim()) return remember({ text: genius, source: 'genius', synced: false });
  if (shazam && shazam.trim()) return remember({ text: shazam, source: 'shazam', synced: false });
  if (lyricsOvh && lyricsOvh.trim()) return remember({ text: lyricsOvh, source: 'lyricsovh', synced: false });
  if (lrcLib && lrcLib.text) return remember({ text: lrcLib.text, source: 'lrclib', synced: false });
  throw new Error('Текст трека недоступен');
});


ipcMain.handle('ym:lyrics:text', async (event, payload) => {
  if (!payload || !payload.token || !payload.trackId) throw new Error('Не указан трек');
  return await yandexLyrics(payload.token, payload.trackId, 'TEXT');
});
ipcMain.handle('ym:whisper:transcribe', async (event, payload) => {
  if (!payload || !payload.token || !payload.trackId) throw new Error('Не указан трек');
  const audioFile = await downloadAudioForAlignment(payload.token, payload.trackId);
  const transcription = await runWhisperTranscription(audioFile, 'auto');
  const text = buildWhisperLrc(transcription.words);
  if (!text) throw new Error('Whisper не нашёл слов в треке');
  return { text: text, source: 'whisper', synced: true, wordSynced: true, language: transcription.language || 'auto' };
});
let loginWindow = null;

ipcMain.handle('ym:login', async () => {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.focus();
    return { alreadyOpen: true };
  }
  const authUrl = 'https://oauth.yandex.ru/authorize?response_type=token&client_id=23cabbbdc6cd418abb4b39c32c41195d';
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
      loginWindow = null;
      resolve(result);
    };
    const parent = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
    loginWindow = new BrowserWindow({
      width: 540,
      height: 740,
      minWidth: 420,
      minHeight: 560,
      parent: parent || undefined,
      modal: Boolean(parent),
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      title: 'Вход через Яндекс ID',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        partition: 'persist:yandex-id'
      }
    });
    const checkUrl = (url) => {
      try {
        const parsed = new URL(url);
        const hash = new URLSearchParams(parsed.hash.replace(/^#/, ''));
        const accessToken = hash.get('access_token') || parsed.searchParams.get('access_token');
        if (accessToken) {
          finish({ token: accessToken });
          return;
        }
        const error = hash.get('error_description') || parsed.searchParams.get('error_description') || hash.get('error') || parsed.searchParams.get('error');
        if (error && parsed.hostname === 'oauth.yandex.ru') finish({ error: error });
      } catch (parseError) {}
    };
    loginWindow.webContents.on('will-navigate', (event, url) => checkUrl(url));
    loginWindow.webContents.on('will-redirect', (event, url) => checkUrl(url));
    loginWindow.webContents.on('did-navigate', (event, url) => checkUrl(url));
    loginWindow.webContents.on('did-navigate-in-page', (event, url) => checkUrl(url));
    loginWindow.on('closed', () => {
      loginWindow = null;
      if (!settled) {
        settled = true;
        resolve({ cancelled: true });
      }
    });
    loginWindow.loadURL(authUrl).catch(() => finish({ error: 'Не удалось открыть страницу входа' }));
  });
});


ipcMain.on('ym:window:control', (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'toggle-maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
  else if (action === 'close') win.close();
});

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: '#09090f',
    frame: false,
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    title: 'YandexVibe',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow = window;
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  window.loadFile(path.join(__dirname, 'index.html'));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('file://')) event.preventDefault(); });
  const sendWindowState = () => { if (!window.isDestroyed()) window.webContents.send('ym:window:state', { maximized: window.isMaximized() }); };
  window.on('maximize', sendWindowState);
  window.on('unmaximize', sendWindowState);
  window.webContents.on('did-finish-load', () => { sendWindowState(); markUpdateHealthy(); });

}

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(createWindow);
}
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
