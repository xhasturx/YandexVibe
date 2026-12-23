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
try { app.setPath('userData', process.env.YANDEXVIBE_USER_DATA_DIR || path.join(app.getPath('appData'), 'YandexMusicNeo')); } catch (error) {}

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
try { if (process.platform === 'win32') app.setAppUserModelId('ru.yandexvibe.app'); } catch (error) {}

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
function bundledBootstrapHash() {
  try {
    return crypto.createHash('sha256')
      .update(fs.readFileSync(path.join(app.getAppPath(), 'main.js')))
      .update(fs.readFileSync(path.join(app.getAppPath(), 'update-core.js')))
      .digest('hex');
  } catch (error) { return ''; }
}
async function prepareFullUpdate(baseResult, assets, version, releaseUrl, notes) {
  const exeName = 'YandexVibe-' + version + '-windows-x64.exe';
  let asset = assets[exeName];
  if (!asset) asset = Object.values(assets).find(function (item) { return String(item.name || '').toLowerCase().endsWith('.exe'); });
  if (!asset) throw new Error('В релизе ' + version + ' нет полной сборки приложения');
  let sha256 = String(asset.digest || '').toLowerCase().replace('sha256:', '');
  if (assets['SHA256SUMS.txt']) {
    try {
      const body = await httpsBuffer(assets['SHA256SUMS.txt'].browser_download_url, { maxBytes: 65536, timeout: 20000, headers: { 'User-Agent': 'YandexVibe/' + effectiveAppVersion() } });
      body.toString('utf8').split(String.fromCharCode(10)).forEach(function (line) {
        if (line.indexOf(asset.name) !== -1) {
          const candidate = line.trim().split(' ')[0].toLowerCase();
          if (candidate.length === 64) sha256 = candidate;
        }
      });
    } catch (error) {}
  }
  if (sha256.length !== 64) throw new Error('Не удалось получить контрольную сумму полной сборки');
  pendingUpdate = {
    mode: 'full',
    version: version,
    full: { name: asset.name, url: asset.browser_download_url, size: Number(asset.size || 0), sha256: sha256 },
    releaseUrl: releaseUrl,
    notes: notes,
    checkedAt: Date.now()
  };
  return Object.assign({}, baseResult, { fullUpdateRequired: false, mode: 'full', changedCount: 1, downloadSize: pendingUpdate.full.size });
}
async function installFullUpdate(update) {
  const directory = path.join(app.getPath('temp'), 'YandexVibe-updates');
  fs.mkdirSync(directory, { recursive: true });
  const destination = path.join(directory, update.full.name);
  const entry = { path: update.full.name, size: update.full.size, sha256: update.full.sha256 };
  let ready = false;
  try { ready = fs.statSync(destination).size === entry.size && sha256File(destination) === entry.sha256; } catch (error) {}
  if (!ready) {
    const temporary = destination + '.part-' + process.pid;
    sendUpdateProgress({ phase: 'download', percent: 5, message: 'Скачиваю полную версию ' + update.version + '. Ничего делать не нужно.' });
    await downloadUpdateFile(update.full.url, temporary, entry, function (received) {
      sendUpdateProgress({ phase: 'download', percent: Math.min(92, Math.round(5 + received * 87 / entry.size)), message: 'Скачиваю полную версию ' + update.version + '. Ничего делать не нужно.' });
    });
    try { fs.rmSync(destination, { force: true }); } catch (error) {}
    fs.renameSync(temporary, destination);
  }
  sendUpdateProgress({ phase: 'verify', percent: 95, message: 'Проверяю полную версию ' + update.version });
  if (fs.statSync(destination).size !== entry.size || sha256File(destination) !== entry.sha256) throw new Error('Проверка полной сборки не пройдена');
  try { fs.rmSync(updatePointerPath(), { force: true }); } catch (error) {}
  const target = process.env.PORTABLE_EXECUTABLE_FILE || '';
  pendingUpdate = null;
  lastUpdateResult = null;
  lastUpdateCheckAt = 0;
  sendUpdateProgress({ phase: 'restart', percent: 100, message: 'Обновление ' + update.version + ' готово. Перезапускаю приложение.' });
  if (!target || !String(target).toLowerCase().endsWith('.exe')) {
    const direct = spawn(destination, [], { detached: true, windowsHide: false, stdio: 'ignore' });
    direct.unref();
  } else {
    const helper = path.join(directory, 'apply-update-' + process.pid + '.ps1');
    const lines = [
      'param([int]$ParentPid, [string]$Source, [string]$Target)',
      '$deadline = (Get-Date).AddSeconds(90)',
      'while ((Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 250 }',
      '$done = $false',
      'for ($i = 0; $i -lt 80; $i++) { try { Copy-Item -LiteralPath $Source -Destination $Target -Force -ErrorAction Stop; $done = $true; break } catch { Start-Sleep -Milliseconds 500 } }',
      'if ($done) { Start-Process -FilePath $Target } else { Start-Process -FilePath $Source }'
    ];
    fs.writeFileSync(helper, lines.join(String.fromCharCode(13) + String.fromCharCode(10)), 'utf8');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', helper, '-ParentPid', String(process.pid), '-Source', destination, '-Target', target], { detached: true, windowsHide: true, stdio: 'ignore' });
    child.unref();
  }
  setTimeout(function () { app.exit(0); }, 800);
  return { ok: true, version: update.version, restarting: true, mode: 'full' };
}
async function autoUpdateOnStartup() {
  if (!app.isPackaged) return;
  try {
    const result = await checkForUpdates();
    if (!result || !result.ok) { setTimeout(autoUpdateOnStartup, 15 * 60 * 1000); return; }
    if (result.updateAvailable) {
      const installed = await installUpdate();
      if (!installed || !installed.ok) setTimeout(autoUpdateOnStartup, 30 * 60 * 1000);
    }
  } catch (error) { setTimeout(autoUpdateOnStartup, 15 * 60 * 1000); }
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
      return prepareFullUpdate(baseResult, assets, version, releaseUrl, notes);
    }
    const manifestAsset = assets['update-manifest.json'];
    if (!manifestAsset) {
      pendingUpdate = null;
      return prepareFullUpdate(baseResult, assets, version, releaseUrl, notes);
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
        return prepareFullUpdate(baseResult, assets, version, releaseUrl, notes);
      }
      return prepareFullUpdate(baseResult, assets, version, releaseUrl, notes);
    }
  }
  if (manifest.bootstrapHash && bundledBootstrapHash() && manifest.bootstrapHash !== bundledBootstrapHash()) {
    return prepareFullUpdate(baseResult, assets, version, releaseUrl, notes);
  }
  const hashes = currentUpdateHashes();
  const changed = manifest.files.filter(function (entry) { return hashes[entry.path] !== entry.sha256; });
  for (const entry of changed) {
    if (!downloadUrls[entry.path]) return prepareFullUpdate(baseResult, assets, version, releaseUrl, notes);
  }
  pendingUpdate = {
    version: version,
    mode: 'overlay',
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
  }
  const update = pendingUpdate;
  if (!update) throw new Error('Обновление не подготовлено');
  if (update.mode === 'full') return installFullUpdate(update);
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
        if (parsed.pathname === '/cache') {
          const name = path.basename(parsed.searchParams.get('f') || '');
          const file = path.join(alignmentCacheDir(), name);
          if (!name || !fs.existsSync(file)) { res.writeHead(404, cors); res.end(); return; }
          const size = fs.statSync(file).size;
          let start = 0;
          let end = size - 1;
          let status = 200;
          const range = req.headers.range || '';
          if (range.indexOf('bytes=') === 0) {
            const parts = range.slice(6).split('-');
            if (parts[0]) start = Math.max(0, Number(parts[0]) || 0);
            if (parts[1]) end = Math.min(size - 1, Number(parts[1]) || end);
            if (start > end) { res.writeHead(416, Object.assign({}, cors, { 'Content-Range': 'bytes */' + size })); res.end(); return; }
            status = 206;
          }
          const out = Object.assign({}, cors, { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'no-store' });
          if (status === 206) out['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
          res.writeHead(status, out);
          if (req.method === 'HEAD') { res.end(); return; }
          fs.createReadStream(file, { start: start, end: end }).pipe(res);
          return;
        }
        if (parsed.pathname === '/hlsmp3') {
          const targetUrl = new URL(parsed.searchParams.get('u') || '');
          if (targetUrl.protocol !== 'https:' || !/(^|\.)(sndcdn\.com|soundcloud\.(com|cloud))$/.test(targetUrl.hostname)) {
            res.writeHead(403, cors);
            res.end();
            return;
          }
          if (req.method === 'HEAD') {
            res.writeHead(200, Object.assign({}, cors, { 'content-type': 'audio/mpeg', 'accept-ranges': 'none', 'cache-control': 'no-store' }));
            res.end();
            return;
          }
          try {
            let playlistText = (await fetchSoundCloudBuffer(targetUrl.href)).toString('utf8');
            let playlistLines = playlistText.split(String.fromCharCode(10)).map(function (line) { return line.trim(); }).filter(Boolean);
            if (playlistText.indexOf('#EXT-X-STREAM-INF') !== -1) {
              const variantLine = playlistLines.find(function (line) { return line.charAt(0) !== '#'; });
              if (variantLine) {
                playlistText = (await fetchSoundCloudBuffer(new URL(variantLine, targetUrl.href).toString())).toString('utf8');
                playlistLines = playlistText.split(String.fromCharCode(10)).map(function (line) { return line.trim(); }).filter(Boolean);
              }
            }
            const segmentUrls = [];
            let hasMap = false;
            playlistLines.forEach(function (line) {
              if (line.indexOf('#EXT-X-MAP:') === 0) {
                hasMap = true;
                const marker = 'URI=' + String.fromCharCode(34);
                const start = line.indexOf(marker);
                if (start !== -1) { const end = line.indexOf(String.fromCharCode(34), start + marker.length); if (end !== -1) segmentUrls.push(new URL(line.slice(start + marker.length, end), targetUrl.href).toString()); }
              } else if (line.charAt(0) !== '#') segmentUrls.push(new URL(line, targetUrl.href).toString());
            });
            if (hasMap && segmentUrls.length) {
              if (!res.headersSent) res.writeHead(200, Object.assign({}, cors, { 'content-type': 'audio/mp4', 'accept-ranges': 'none', 'cache-control': 'no-store' }));
              const pendingSegments = new Map();
              function fetchSegmentAt(index) { if (!pendingSegments.has(index)) pendingSegments.set(index, fetchSoundCloudBuffer(segmentUrls[index])); return pendingSegments.get(index); }
              for (let index = 0; index < segmentUrls.length; index++) {
                const part = await fetchSegmentAt(index);
                if (res.writableEnded || res.destroyed) return;
                res.write(part);
              }
              try { res.end(); } catch (endError) {}
              return;
            }
          } catch (mp4Error) { if (res.headersSent) { try { res.end(); } catch (endError) {} return; } }
          const playlistUrl = 'http://127.0.0.1:' + streamPort + '/stream?u=' + encodeURIComponent(targetUrl.href);
          const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-allowed_extensions', 'ALL', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', playlistUrl, '-vn', '-ac', '2', '-ar', '44100', '-codec:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', 'pipe:1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
          let sent = false;
          let stderr = '';
          child.stderr.on('data', function (data) { stderr += data; if (stderr.length > 2000) stderr = stderr.slice(-2000); });
          child.stdout.once('data', function (chunk) {
            sent = true;
            res.writeHead(200, Object.assign({}, cors, { 'content-type': 'audio/mpeg', 'accept-ranges': 'none', 'cache-control': 'no-store' }));
            res.write(chunk);
            child.stdout.pipe(res);
          });
          function fail() {
            if (!sent && !res.headersSent) { try { res.writeHead(502, cors); } catch (error) {} }
            try { res.end(); } catch (error) {}
          }
          child.on('error', fail);
          child.on('close', function (code) { if (!sent) fail(); else { try { res.end(); } catch (error) {} } });
          res.on('close', function () { if (!res.writableEnded) { try { child.kill(); } catch (error) {} } });
          return;
        }
        if (parsed.pathname !== '/stream') {
          res.writeHead(404, cors);
          res.end();
          return;
        }
        const targetUrl = new URL(parsed.searchParams.get('u') || '');
        if (targetUrl.protocol !== 'https:' || !/(^|\.)(yandex\.(net|ru)|sndcdn\.com|soundcloud\.(com|cloud))$/.test(targetUrl.hostname)) {
          res.writeHead(403, cors);
          res.end();
          return;
        }
        const headers = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
          'Accept': 'audio/*,*/*;q=0.8'
        };
        if (req.headers.range) headers.Range = req.headers.range;
        else if (targetUrl.hostname.indexOf('soundcloud.cloud') !== -1 || targetUrl.hostname.indexOf('sndcdn.com') !== -1) headers.Range = 'bytes=0-';
        let upstream;
        if (targetUrl.hostname.indexOf('sndcdn.com') !== -1) {
          upstream = await soundcloudFetch(targetUrl.href, { headers: headers, redirect: 'follow' });
        } else {
          try { upstream = await fetch(targetUrl, { headers: headers, signal: controller.signal, redirect: 'follow' }); } catch (upstreamError) { upstream = await soundcloudFetch(targetUrl.href, { headers: headers, redirect: 'follow' }); }
        }
        const out = Object.assign({}, cors, {
          'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
          'Cache-Control': 'no-store'
        });
        ['content-type', 'content-length', 'content-range'].forEach((name) => {
          const value = upstream.headers.get(name);
          if (value) out[name] = value;
        });
        const upstreamType = upstream.headers.get('content-type') || '';
        if (upstream.ok && (upstreamType.indexOf('mpegurl') !== -1 || targetUrl.pathname.indexOf('.m3u8') !== -1)) {
          const playlist = await upstream.text();
          const proxied = function (value) { return 'http://127.0.0.1:' + streamPort + '/stream?u=' + encodeURIComponent(new URL(value, upstream.url).toString()); };
          const rewritten = playlist.split(String.fromCharCode(10)).map(function (line) {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.charAt(0) === '#') return line.replace(/URI="([^"]+)"/, function (match, uri) { return 'URI="' + proxied(uri) + '"'; });
            return proxied(trimmed);
          }).join(String.fromCharCode(10));
          out['content-type'] = 'application/vnd.apple.mpegurl';
          delete out['content-length'];
          res.writeHead(upstream.status, out);
          res.end(req.method === 'HEAD' ? '' : rewritten);
          return;
        }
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

async function getDirectStreamUrl(token, trackId, quality) {
  if (!token || !trackId) {
    throw new Error('Не указан трек');
  }
  const info = await apiRequest(token, '/tracks/' + encodeURIComponent(trackId) + '/download-info');
  if (!info.ok || !info.data || !Array.isArray(info.data.result) || !info.data.result.length) {
    throw new Error('Не удалось получить ссылку на аудиопоток');
  }
  const variants = info.data.result.slice().sort((a, b) => (a.bitrateInKbps || 0) - (b.bitrateInKbps || 0));
  const mp3Variants = variants.filter((item) => item.codec === 'mp3');
  const pool = mp3Variants.length ? mp3Variants : variants;
  let chosen = pool[pool.length - 1];
  if (quality === 'eco') chosen = pool[0];
  else if (quality === 'balance') chosen = pool.reduce((best, item) => Math.abs((item.bitrateInKbps || 0) - 160) < Math.abs((best.bitrateInKbps || 0) - 160) ? item : best, pool[0]);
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

let soundcloudClientIdValue = '';
let soundcloudClientIdAt = 0;
class BoundedMap extends Map { constructor(limit) { super(); this.limit = Math.max(1, Number(limit) || 1); } set(key, value) { if (this.has(key)) this.delete(key); super.set(key, value); while (this.size > this.limit) this.delete(this.keys().next().value); return this; } }
const soundcloudTrackCache = new BoundedMap(300);
async function soundcloudFetch(url, options) {
  const opts = options || {};
  try {
    const electronNet = require('electron').net;
    if (electronNet && electronNet.fetch) {
      const request = electronNet.fetch(url, opts);
      request.catch(function () {});
      return await Promise.race([request, new Promise(function (resolve, reject) { setTimeout(function () { reject(new Error('SoundCloud timeout')); }, 25000); })]);
    }
  } catch (error) { if (error && /timeout/i.test(String(error.message || error))) throw error; }
  return fetch(url, opts);
}
async function soundcloudClientId(force) {
  if (!force && soundcloudClientIdValue && Date.now() - soundcloudClientIdAt < 21600000) return soundcloudClientIdValue;
  const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36', 'Accept': 'text/html,application/json' };
  function timed(url, options, ms) { const request = soundcloudFetch(url, options); request.catch(function () {}); return Promise.race([request, new Promise(function (resolve, reject) { setTimeout(function () { reject(new Error('SoundCloud timeout')); }, ms); })]); }
  function tokensFrom(text, out) { ['client_id', 'clientId'].forEach(function (key) { let pos = text.indexOf(key); let seen = 0; while (pos !== -1 && seen < 40) { const tail = text.slice(pos + key.length, pos + key.length + 160); tail.split(/[^A-Za-z0-9]+/).filter(function (x) { return x.length >= 20 && x.length <= 40; }).slice(0, 3).forEach(function (x) { if (out.indexOf(x) === -1) out.push(x); }); pos = text.indexOf(key, pos + key.length); seen++; } }); }
  async function valid(token) { try { const u = new URL('https://api-v2.soundcloud.com/search/tracks'); u.searchParams.set('q', 'phonk'); u.searchParams.set('limit', '1'); u.searchParams.set('client_id', token); const r = await timed(u.href, { headers: { 'User-Agent': headers['User-Agent'], 'Accept': 'application/json' } }, 10000); if (!r.ok) return false; const data = await r.json().catch(function () { return null; }); return Boolean(data && Array.isArray(data.collection) && data.collection.length); } catch (error) { return false; } }
  const hosts = ['https://m.soundcloud.com/discover', 'https://m.soundcloud.com/'];
  let lastError = null;
  for (const host of hosts) {
    try {
      const page = await timed(host, { headers: headers }, 15000);
      if (!page.ok) throw new Error('SoundCloud HTTP ' + page.status);
      const html = await page.text();
      const candidates = [];
      tokensFrom(html, candidates);
      const scripts = [];
      ['src=', 'href='].forEach(function (marker) { html.split(marker).slice(1).forEach(function (part) { let v = part; if (v[0] === String.fromCharCode(34) || v[0] === String.fromCharCode(39)) v = v.slice(1); v = v.split(String.fromCharCode(34))[0].split(String.fromCharCode(39))[0].split(' ')[0].split('>')[0]; if (v.indexOf('.js') !== -1) { try { const u = new URL(v, host).href; if (scripts.indexOf(u) === -1) scripts.push(u); } catch (error) {} } }); });
      for (let i = 0; i < scripts.length; i += 8) {
        const batch = scripts.slice(i, i + 8);
        const texts = await Promise.all(batch.map(async function (url) { try { const r = await timed(url, { headers: { 'User-Agent': headers['User-Agent'] } }, 8000); return r.ok ? await r.text() : ''; } catch (error) { return ''; } }));
        texts.forEach(function (t) { if (t) tokensFrom(t, candidates); });
        for (const token of candidates.splice(0, candidates.length)) { if (await valid(token)) { soundcloudClientIdValue = token; soundcloudClientIdAt = Date.now(); return token; } }
      }
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error('SoundCloud не отдал ключ каталога');
}
async function soundcloudJson(pathValue, params, retry) {
  const clientId = await soundcloudClientId(false);
  const url = new URL('https://api-v2.soundcloud.com' + pathValue);
  Object.keys(params || {}).forEach(function (key) { url.searchParams.set(key, String(params[key])); });
  url.searchParams.set('client_id', clientId);
  const response = await soundcloudFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36', 'Accept': 'application/json' } });
  if ((response.status === 401 || response.status === 403) && retry !== false) { await soundcloudClientId(true); return soundcloudJson(pathValue, params, false); }
  if (!response.ok) throw new Error('SoundCloud вернул ошибку ' + response.status);
  return response.json();
}
function normalizeSoundCloudTrack(item) {
  if (!item || !item.id || !item.title || item.streamable === false) return null;
  if (item.policy && item.policy !== 'ALLOW') return null;
  if (item.full_duration && item.duration && Number(item.duration) < Number(item.full_duration) - 5000) return null;
  const transcodings = item.media && Array.isArray(item.media.transcodings) ? item.media.transcodings : [];
  if (!transcodings.some(function (entry) { const protocol = entry.format && entry.format.protocol; return protocol === 'progressive' || protocol === 'hls'; })) return null;
  const username = item.user && item.user.username ? item.user.username : 'SoundCloud';
  soundcloudTrackCache.set(String(item.id), item);
  return { id: 'sc:' + item.id, source: 'soundcloud', title: item.title, artist: username, artists: [{ id: null, name: username, cover: '' }], duration: Math.round((Number(item.duration) || 0) / 1000), tag: item.genre || 'SoundCloud', genre: item.genre || '', tagList: item.tag_list || '', cover: String(item.artwork_url || (item.user && item.user.avatar_url) || '').replace('-large.', '-t500x500.'), gradient: '--a:#ff5500;--b:#7c2d12', liked: false, fullId: null, permalink: item.permalink_url || '', progressive: transcodings.some(function (entry) { return entry.format && entry.format.protocol === 'progressive'; }), playbackCount: Number(item.playback_count) || 0, likesCount: Number(item.likes_count) || 0, repostsCount: Number(item.reposts_count) || 0, followersCount: Number(item.user && item.user.followers_count) || 0, createdAt: item.created_at || '', explicit: Boolean(item.explicit) };
}
async function soundcloudCatalog(query) {
  const queries = query ? [query] : ['phonk', 'electronic', 'lofi', 'hip hop', 'indie'];
  const settled = await Promise.allSettled(queries.map(function (value) { return soundcloudJson('/search/tracks', { q: value, limit: 50, offset: 0, linked_partitioning: 1, app_locale: 'ru' }); }));
  const seen = new Set();
  const tracks = [];
  settled.forEach(function (result) {
    const collection = result.status === 'fulfilled' && result.value && Array.isArray(result.value.collection) ? result.value.collection : [];
    collection.forEach(function (item) { const track = normalizeSoundCloudTrack(item); if (track && !seen.has(track.id)) { seen.add(track.id); tracks.push(track); } });
  });
  tracks.sort(function (a, b) { return Number(b.progressive) - Number(a.progressive) || b.playbackCount - a.playbackCount; });
  return tracks.slice(0, 60);
}
async function soundcloudStreamUrls(trackId, permalink, quality) {
  const id = String(trackId || '').replace(/^sc:/, '');
  let item = soundcloudTrackCache.get(id);
  if (!item && permalink) item = await soundcloudJson('/resolve', { url: permalink });
  if (!item && id) item = await soundcloudJson('/tracks/' + encodeURIComponent(id), {});
  const transcodings = item && item.media && Array.isArray(item.media.transcodings) ? item.media.transcodings.filter(function (entry) { const protocol = entry.format && entry.format.protocol; return protocol === 'progressive' || protocol === 'hls'; }) : [];
  transcodings.sort(function (a, b) {
    function score(entry) { const protocol = entry.format && entry.format.protocol ? entry.format.protocol : ''; const mime = entry.format && entry.format.mime_type ? entry.format.mime_type : ''; if (protocol === 'progressive') return 0; if (protocol === 'hls' && mime.indexOf('mp4') !== -1) return 1; if (protocol === 'hls') return 2; return 3; }
    const qualityRank = function (entry) { const value = String(entry.quality || '').toLowerCase(); return value.indexOf('hq') !== -1 || value.indexOf('high') !== -1 ? 2 : value.indexOf('sq') !== -1 || value.indexOf('low') !== -1 ? 0 : 1; };
    if (quality === 'eco') return score(a) - score(b) || qualityRank(a) - qualityRank(b);
    if (quality === 'balance') return score(a) - score(b) || Math.abs(qualityRank(a) - 1) - Math.abs(qualityRank(b) - 1);
    return score(a) - score(b) || qualityRank(b) - qualityRank(a);
  });
  const urls = [];
  for (const transcoding of transcodings) {
    if (!transcoding.url) continue;
    const separator = transcoding.url.indexOf('?') === -1 ? '?' : '&';
    const response = await soundcloudFetch(transcoding.url + separator + 'client_id=' + encodeURIComponent(await soundcloudClientId(false)), { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36', 'Accept': 'application/json' } });
    if (!response.ok) continue;
    const data = await response.json().catch(function () { return null; });
    if (data && data.url && urls.indexOf(data.url) === -1) urls.push(data.url);
  }
  if (urls.length) return urls;
  throw new Error('SoundCloud не отдал поток этого трека');
}
async function soundcloudStreamUrl(trackId, permalink) {
  const urls = await soundcloudStreamUrls(trackId, permalink);
  return urls[0];
}
ipcMain.handle('sc:catalog', async (event, payload) => soundcloudCatalog(payload && payload.query ? String(payload.query).trim() : ''));
ipcMain.handle('ym:stream', async (event, payload) => {
  if (!payload || !payload.trackId) throw new Error('Не указан трек');
  if (payload.source === 'soundcloud' || String(payload.trackId).indexOf('sc:') === 0) {
    const directUrls = await soundcloudStreamUrls(payload.trackId, payload.permalink || '', payload.quality || 'good');
    const progressive = directUrls.find(function (url) { return url.indexOf('.m3u8') === -1; });
    if (progressive) {
      return proxyStreamUrl(progressive);
    }
    const hls = directUrls.find(function (url) { return url.indexOf('.m3u8') !== -1; });
    if (hls) {
      const port = await ensureStreamServer();
      return 'http://127.0.0.1:' + port + '/hlsmp3?u=' + encodeURIComponent(hls);
    }
    const file = await downloadAudioForAlignment('', payload.trackId);
    const port = await ensureStreamServer();
    return 'http://127.0.0.1:' + port + '/cache?f=' + encodeURIComponent(path.basename(file));
  }
  if (!payload.token) throw new Error('Не указан трек');
  return proxyStreamUrl(await getDirectStreamUrl(payload.token, payload.trackId, payload.quality || 'good'));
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
  const titleRatio = foundTitle && wantedTitle ? Math.min(foundTitle.length, wantedTitle.length) / Math.max(foundTitle.length, wantedTitle.length) : 0;
  if (foundTitle && wantedTitle && foundTitle !== wantedTitle && foundTitle.indexOf(wantedTitle) === -1 && wantedTitle.indexOf(foundTitle) === -1) score -= 180;
  else if (titleRatio < 0.55) score -= 90;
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
  const ranked = Array.from(candidates.values()).filter((entry) => entry.score >= 140).sort((a, b) => b.score - a.score);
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
  if (!best || best.score < 140) return null;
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

const lyricsCache = new BoundedMap(120);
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
  if (!best || best.score < 140) return '';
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



const lyricsAlignmentCache = new BoundedMap(80);
const lyricsAlignmentJobs = new Map();
function hashLyricsText(text) {
  let hash = 2166136261;
  const value = String(text || '');
  for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return 'v3-' + (hash >>> 0).toString(16);
}
function formatLrcTime(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  const rest = value - minutes * 60;
  return String(minutes).padStart(2, '0') + ':' + rest.toFixed(3).padStart(6, '0');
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
  if (!clean) return 0.04;
  return Math.pow(Math.max(1, clean.length), 0.72) + 0.55;
}
function alignSequences(lyricWords, asrWords, expectedTimes, options) {
  const strongTimePrior = Boolean(options && options.strongTimePrior);
  const n = lyricWords.length;
  const m = asrWords.length;
  const dp = [];
  const choice = [];
  const sims = [];
  const simCache = new Map();
  for (let i = 0; i <= n; i++) { dp.push(new Float64Array(m + 1)); choice.push(new Int8Array(m + 1)); sims.push(new Float64Array(m + 1)); }
  for (let i = 1; i <= n; i++) { dp[i][0] = i * -0.42; choice[i][0] = 2; }
  for (let j = 1; j <= m; j++) { dp[0][j] = j * -0.22; choice[0][j] = 3; }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cacheKey = lyricWords[i - 1] + String.fromCharCode(0) + asrWords[j - 1].word;
      let sim = simCache.get(cacheKey);
      if (sim === undefined) { sim = wordSimilarity(lyricWords[i - 1], asrWords[j - 1].word); simCache.set(cacheKey, sim); }
      sims[i][j] = sim;
      const probability = Number(asrWords[j - 1].probability);
      let matchScore = sim >= 0.45 ? 1.7 * sim + 0.15 * (Number.isFinite(probability) ? probability : 0.5) : -1.1;
      const expected = expectedTimes ? Number(expectedTimes[i - 1]) : NaN;
      if (sim >= 0.45 && Number.isFinite(expected)) {
        const timeDiff = Math.abs((Number(asrWords[j - 1].start) || 0) - expected);
        matchScore -= strongTimePrior ? Math.min(5, Math.pow(timeDiff / 3, 2)) : Math.min(2.4, timeDiff / 6);
      }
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
    const item = { start: cursor, end: cursor + Math.max(0.08, span) };
    cursor += span;
    return item;
  });
}
function selectAlignmentAnchors(rawAnchors, expectedTimes, options) {
  if (!rawAnchors.length) return [];
  const strongExpected = Boolean(options && options.strongTimePrior);
  const diffs = [];
  rawAnchors.forEach(function (anchor) {
    const expected = expectedTimes ? Number(expectedTimes[anchor.index]) : NaN;
    if (Number.isFinite(expected) && (anchor.sim || 0) >= 0.6) diffs.push(anchor.start - expected);
  });
  diffs.sort(function (a, b) { return a - b; });
  const medianDiff = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 0;
  function anchorScore(anchor) {
    let score = 1.6 * (Number(anchor.sim) || 0.5);
    const expected = expectedTimes ? Number(expectedTimes[anchor.index]) : NaN;
    if (Number.isFinite(expected)) {
      const deviation = Math.abs((anchor.start - expected) - medianDiff);
      if (strongExpected) score -= Math.min(4, Math.pow(Math.max(0, deviation - 2.5) / 2.5, 2));
      else score -= Math.min(2, Math.pow(Math.max(0, deviation - 5) / 5, 2));
    }
    return score;
  }
  const dp = new Array(rawAnchors.length).fill(-Infinity);
  const previous = new Array(rawAnchors.length).fill(-1);
  for (let i = 0; i < rawAnchors.length; i++) {
    let best = anchorScore(rawAnchors[i]) - i * 0.04;
    let bestPrevious = -1;
    for (let j = 0; j < i; j++) {
      const deltaIndex = rawAnchors[i].index - rawAnchors[j].index;
      const deltaTime = rawAnchors[i].start - rawAnchors[j].start;
      if (deltaIndex <= 0 || deltaTime < deltaIndex * 0.085) continue;
      let candidate = dp[j] + anchorScore(rawAnchors[i]) - Math.max(0, i - j - 1) * 0.08;
      const wordsPerSecond = deltaIndex / Math.max(deltaTime, 0.01);
      if (wordsPerSecond > 7) candidate -= (wordsPerSecond - 7) * 0.35;
      const expectedGap = deltaIndex * 0.34;
      if (deltaTime > expectedGap + 10) candidate -= Math.min(1.2, (deltaTime - expectedGap - 10) / 20);
      if (candidate > best) { best = candidate; bestPrevious = j; }
    }
    dp[i] = best;
    previous[i] = bestPrevious;
  }
  let endIndex = 0;
  let endScore = -Infinity;
  for (let i = 0; i < rawAnchors.length; i++) {
    const score = dp[i] - (rawAnchors.length - 1 - i) * 0.04;
    if (score > endScore) { endScore = score; endIndex = i; }
  }
  const selected = [];
  for (let i = endIndex; i >= 0; i = previous[i]) selected.push(rawAnchors[i]);
  return selected.reverse();
}
function assignTimesFromMatches(lyricWords, matches, duration, expectedTimes, options) {
  const rawAnchors = Array.from(matches.entries()).map(function (entry) { return { index: entry[0], start: entry[1].start, end: Math.max(entry[1].end, entry[1].start + 0.08), wordLength: normalizeAlignWord(lyricWords[entry[0]]).length, sim: Number(entry[1].sim) || 0 }; }).sort(function (a, b) { return a.index - b.index; });
  rawAnchors.forEach(function (anchor) {
    const maxDuration = Math.min(1.35, 0.32 + anchor.wordLength * 0.09);
    anchor.end = Math.min(anchor.end, anchor.start + maxDuration);
    if (anchor.end < anchor.start + 0.08) anchor.end = anchor.start + 0.08;
  });
  const anchors = selectAlignmentAnchors(rawAnchors, expectedTimes, options);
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
    const estimated = Math.max(0.25, totalWeight * 0.12);
    if (previous && next) {
      startTime = Math.min(previous.end, previous.start + 0.48);
      endTime = next.start;
      if (endTime - startTime > estimated + 0.65) startTime = Math.max(startTime, endTime - estimated);
      if (endTime <= startTime) endTime = startTime + estimated;
    } else if (next) { endTime = next.start; startTime = Math.max(0, endTime - estimated); }
    else if (previous) { startTime = Math.min(previous.end, previous.start + 0.48); endTime = startTime + estimated; }
    else { startTime = 0; endTime = Math.max(1, estimated); }
    const runTimes = distributeWords(runWords, startTime, endTime);
    runTimes.forEach(function (item, offset) { times[i + offset] = item; });
    i = j;
  }
  let previousStart = -Infinity;
  times.forEach(function (item) {
    item.start = Math.max(0, item.start);
    if (item.start < previousStart + 0.03) item.start = previousStart + 0.03;
    if (item.end < item.start + 0.08) item.end = item.start + 0.08;
    if (duration && item.end > duration) item.end = Math.max(item.start + 0.08, duration);
    previousStart = item.start;
  });
  for (let index = times.length - 2; index >= 0; index--) {
    const item = times[index];
    const next = times[index + 1];
    if (item.end > next.start) item.end = Math.max(item.start + 0.05, next.start);
  }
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
    if (offsetMatch) { offset = -Number(offsetMatch[1]) / 1000; return; }
    if (synced) {
      const stampRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
      const stamps = [];
      let match;
      while ((match = stampRe.exec(line)) !== null) stamps.push(lrcStampSeconds(match[1], match[2], match[3]) + offset);
      if (!stamps.length) return;
      const cleanText = line.replace(stampRe, '').replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
      if (!cleanText || /^\[[^\]]+\]$/.test(cleanText)) return;
      const words = cleanAlignWords(cleanText);
      if (words.length) stamps.forEach(function (stamp) { lines.push({ text: cleanText, start: stamp, words: words }); });
      return;
    }
    if (/^\[[^\]]+\]$/.test(line)) return;
    if (/^(you might also like|embed|share)$/i.test(line)) return;
    const words = cleanAlignWords(line);
    if (words.length) lines.push({ text: line, start: null, words: words });
  });
  if (synced) lines.sort(function (a, b) { return a.start - b.start; });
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
function expectedLyricTimes(parsed, duration) {
  const times = [];
  if (!parsed || !parsed.lines) return times;
  parsed.lines.forEach(function (line, lineIndex) {
    const lineStart = Number(line.start);
    const nextStart = lineIndex + 1 < parsed.lines.length ? Number(parsed.lines[lineIndex + 1].start) : NaN;
    let span = Math.max(0.8, line.words.length / 2.4);
    if (Number.isFinite(lineStart) && Number.isFinite(nextStart) && nextStart > lineStart) span = Math.min(span, nextStart - lineStart);
    line.words.forEach(function (word, wordIndex) {
      if (Number.isFinite(lineStart)) times.push(lineStart + span * wordIndex / Math.max(1, line.words.length));
      else if (duration > 30) times.push(duration * times.length / Math.max(1, parsed.words.length));
      else times.push(NaN);
    });
  });
  return times;
}
function alignWithTimePrior(words, asrWords, expectedTimes, options) {
  const strongTimePrior = Boolean(options && options.strongTimePrior);
  const hasExpected = Boolean(expectedTimes && expectedTimes.some(function (value) { return Number.isFinite(Number(value)); }));
  if (!hasExpected) return alignSequences(words, asrWords);
  let firstWasConstrained = strongTimePrior;
  let first = strongTimePrior ? alignSequences(words, asrWords, expectedTimes, options) : alignSequences(words, asrWords);
  if (strongTimePrior && first.matched < 4) { first = alignSequences(words, asrWords); firstWasConstrained = false; }
  if (first.matched < 4) return first;
  const offsets = [];
  first.matches.forEach(function (match, index) {
    const expected = Number(expectedTimes[index]);
    if (match.sim >= 0.68 && Number.isFinite(expected)) offsets.push(match.start - expected);
  });
  if (offsets.length < 4) return first;
  offsets.sort(function (a, b) { return a - b; });
  const median = offsets[Math.floor(offsets.length / 2)];
  const inliers = offsets.filter(function (value) { return Math.abs(value - median) <= 2.5; });
  if (inliers.length < 4 || inliers.length < offsets.length * 0.45) return first;
  inliers.sort(function (a, b) { return a - b; });
  const offsetLimit = strongTimePrior ? 8 : 20;
  const offset = Math.max(-offsetLimit, Math.min(offsetLimit, inliers[Math.floor(inliers.length / 2)]));
  if (strongTimePrior && firstWasConstrained && Math.abs(offset) < 0.35) return first;
  const shifted = expectedTimes.map(function (value) { return Number.isFinite(Number(value)) ? Number(value) + offset : value; });
  const second = alignSequences(words, asrWords, shifted, options);
  const requiredRatio = strongTimePrior ? 0.85 : 0.72;
  return second.matched >= Math.max(4, first.matched * requiredRatio) ? second : first;
}
function alignLyricsWithAsr(text, synced, asrWords, duration) {
  const parsed = parseLyricLinesForAlignment(text, synced);
  const cleanAsr = (asrWords || []).filter(function (word) { return word && normalizeAlignWord(word.word) && Number.isFinite(Number(word.start)) && Number.isFinite(Number(word.end)); }).map(function (word) { const start = Math.max(0, Number(word.start) - 0.07); return { word: String(word.word), start: start, end: Math.max(start + 0.08, Number(word.end) - 0.03), probability: Number(word.probability) }; }).sort(function (a, b) { return a.start - b.start; });
  if (!parsed.words.length || cleanAsr.length < 4) return null;
  if (synced) {
    const expectedTimes = expectedLyricTimes(parsed, duration);
    const globalResult = alignWithTimePrior(parsed.words, cleanAsr, expectedTimes, { strongTimePrior: true });
    const globalAverage = globalResult.matched ? globalResult.simSum / globalResult.matched : 0;
    if (globalResult.matched >= Math.max(4, Math.ceil(parsed.words.length * 0.35)) && globalAverage >= 0.55) {
      const globalTimes = assignTimesFromMatches(parsed.words, globalResult.matches, duration, expectedTimes, { strongTimePrior: true });
      if (globalTimes) return { text: buildEnhancedLrc(parsed.lines, globalTimes), confidence: globalResult.matched / parsed.words.length, averageSimilarity: globalAverage };
    }
    let times = [];
    let matchedTotal = 0;
    let simTotal = 0;
    parsed.lines.forEach(function (line, lineIndex) {
      const start = Number(line.start) || 0;
      const nextStart = lineIndex + 1 < parsed.lines.length ? Number(parsed.lines[lineIndex + 1].start) : (duration || start + Math.max(2, line.words.length * 0.4));
      const windowWords = cleanAsr.filter(function (word) { return word.end >= start - 0.55 && word.start <= nextStart + 0.35; });
      const result = alignSequences(line.words, windowWords, line.words.map(function (word, wordIndex) { return start + Math.max(0.8, Math.min(nextStart - start, line.words.length / 2.4)) * wordIndex / Math.max(1, line.words.length); }));
      let lineTimes = null;
      if (result.matched >= Math.max(1, Math.ceil(line.words.length * 0.35))) lineTimes = assignTimesFromMatches(line.words, result.matches, duration);
      if (!lineTimes) lineTimes = distributeWords(line.words, start, Math.max(start + 0.8, Math.min(nextStart, start + Math.max(0.85, line.words.length / 2.65))));
      matchedTotal += result.matched;
      simTotal += result.simSum;
      times = times.concat(lineTimes);
    });
    const confidence = matchedTotal / parsed.words.length;
    if (confidence < 0.35) return null;
    let previousStart = -Infinity;
    times.forEach(function (item) { item.start = Math.max(0, item.start); if (item.start < previousStart + 0.03) item.start = previousStart + 0.03; if (item.end < item.start + 0.08) item.end = item.start + 0.08; previousStart = item.start; });
    for (let index = times.length - 2; index >= 0; index--) { const item = times[index]; const next = times[index + 1]; if (item.end > next.start) item.end = Math.max(item.start + 0.03, next.start); }
    return { text: buildEnhancedLrc(parsed.lines, times), confidence: confidence, averageSimilarity: matchedTotal ? simTotal / matchedTotal : 0 };
  }
  const expectedTimes = expectedLyricTimes(parsed, duration);
  const result = alignWithTimePrior(parsed.words, cleanAsr, expectedTimes);
  const averageSimilarity = result.matched ? result.simSum / result.matched : 0;
  if (result.matched < Math.max(4, parsed.words.length * 0.30) || averageSimilarity < 0.55) return null;
  const times = assignTimesFromMatches(parsed.words, result.matches, duration, expectedTimes);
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
    const start = Math.max(0, Number(word.start) - 0.07); return { word: String(word.word).trim(), start: start, end: Math.max(start + 0.08, Number(word.end) - 0.03) };
  }).sort(function (a, b) { return a.start - b.start; });
  for (let index = 0; index < clean.length; index++) {
    const word = clean[index];
    const previous = clean[index - 1];
    if (previous && word.start < previous.start + 0.04) word.start = previous.start + 0.04;
    const maxDuration = Math.min(2.2, Math.max(0.55, 0.38 + word.word.length * 0.11));
    word.end = Math.min(Math.max(word.end, word.start + 0.04), word.start + maxDuration);
    if (previous && previous.end > word.start) previous.end = Math.max(previous.start + 0.04, word.start);
  }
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
let alignmentCacheDirValue = '';
function alignmentCacheDir() {
  if (alignmentCacheDirValue) { try { fs.mkdirSync(alignmentCacheDirValue, { recursive: true }); } catch (error) {} return alignmentCacheDirValue; }
  const candidates = [path.join(app.getPath('userData'), 'lyrics-align-cache'), path.join(require('os').tmpdir(), 'YandexVibe', 'lyrics-align-cache'), path.join(__dirname, '.yv-cache', 'lyrics-align-cache'), path.join(process.cwd(), '.yv-cache', 'lyrics-align-cache')];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const testFile = path.join(dir, '.write-test');
      fs.writeFileSync(testFile, 'ok');
      fs.rmSync(testFile, { force: true });
      alignmentCacheDirValue = dir;
      return dir;
    } catch (error) {}
  }
  alignmentCacheDirValue = candidates[candidates.length - 1];
  return alignmentCacheDirValue;
}
async function fetchSoundCloudBuffer(url) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      async function grab(useElectron, ms) {
        const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36', 'Accept': 'audio/*,*/*;q=0.8', 'Range': 'bytes=0-' };
        if (useElectron) {
          const response = await soundcloudFetch(url, { headers: headers });
          if (!response.ok) throw new Error('SoundCloud HTTP ' + response.status);
          return Buffer.from(await response.arrayBuffer());
        }
        const controller = new AbortController();
        const timer = setTimeout(function () { controller.abort(); }, ms);
        try {
          const response = await fetch(url, { headers: headers, signal: controller.signal, redirect: 'follow' });
          if (!response.ok) throw new Error('SoundCloud HTTP ' + response.status);
          return Buffer.from(await response.arrayBuffer());
        } finally { clearTimeout(timer); }
      }
      async function raceGrab(useElectron, ms) {
        const work = grab(useElectron, ms);
        work.catch(function () {});
        return Promise.race([work, new Promise(function (resolve, reject) { setTimeout(function () { reject(new Error('SoundCloud segment timeout')); }, ms); })]);
      }
      try { return await raceGrab(false, 7000); } catch (plainError) { return await raceGrab(true, 9000); }
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise(function (resolve) { setTimeout(resolve, 400 * (attempt + 1)); });
    }
  }
  throw lastError || new Error('SoundCloud download failed');
}
async function downloadSoundCloudHlsToMp3(direct, file) {
  const playlist = (await fetchSoundCloudBuffer(direct)).toString('utf8');
  const lines = playlist.split(String.fromCharCode(10)).map(function (line) { return line.trim(); }).filter(Boolean);
  if (playlist.indexOf('#EXT-X-STREAM-INF') !== -1) {
    const variant = lines.find(function (line) { return line.charAt(0) !== '#'; });
    if (!variant) throw new Error('SoundCloud playlist has no variant');
    return downloadSoundCloudHlsToMp3(new URL(variant, direct).toString(), file);
  }
  const urls = [];
  lines.forEach(function (line) {
    if (line.indexOf('#EXT-X-MAP:') === 0) {
      const marker = 'URI="';
      const start = line.indexOf(marker);
      if (start !== -1) { const end = line.indexOf('"', start + marker.length); if (end !== -1) urls.push(new URL(line.slice(start + marker.length, end), direct).toString()); }
    } else if (line.charAt(0) !== '#') urls.push(new URL(line, direct).toString());
  });
  if (!urls.length) throw new Error('SoundCloud playlist has no segments');
  const buffers = new Array(urls.length);
  for (let start = 0; start < urls.length; start += 8) {
    const batch = urls.slice(start, start + 8);
    const parts = await Promise.all(batch.map(function (url) { return fetchSoundCloudBuffer(url); }));
    parts.forEach(function (part, index) { buffers[start + index] = part; });
  }
  const inputFile = file + '.input';
  const tempFile = file + '.part.mp3';
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (error) {}
  fs.writeFileSync(inputFile, Buffer.concat(buffers));
  try {
    await new Promise(function (resolve, reject) {
      const child = spawn('ffmpeg', ['-y', '-v', 'error', '-i', inputFile, '-vn', '-ac', '2', '-ar', '44100', '-codec:a', 'libmp3lame', '-b:a', '192k', tempFile], { windowsHide: true, stdio: 'ignore' });
      let stderr = '';
      if (child.stderr) child.stderr.on('data', function (data) { stderr += data; if (stderr.length > 2000) stderr = stderr.slice(-2000); });
      child.on('error', reject);
      child.on('close', function (code) {
        if (code === 0) { try { fs.rmSync(file, { force: true }); fs.renameSync(tempFile, file); resolve(); } catch (error) { reject(error); } }
        else reject(new Error('ffmpeg local SoundCloud ' + stderr.trim().slice(-300)));
      });
    });
  } finally {
    try { fs.rmSync(inputFile, { force: true }); } catch (error) {}
    try { fs.rmSync(tempFile, { force: true }); } catch (error) {}
  }
}
const audioDownloadJobs = new Map();
async function downloadAudioForAlignment(token, trackId) {
  const key = String(trackId);
  if (!audioDownloadJobs.has(key)) {
    const job = downloadAudioForAlignmentInner(token, trackId).finally(function () { audioDownloadJobs.delete(key); });
    audioDownloadJobs.set(key, job);
  }
  return audioDownloadJobs.get(key);
}
async function downloadAudioForAlignmentInner(token, trackId) {
  const dir = alignmentCacheDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (error) {}
  const safeId = String(trackId).replace(/[^a-z0-9_-]/gi, '_');
  const file = path.join(dir, safeId + '.mp3');
  if (fs.existsSync(file) && fs.statSync(file).size > 100000) return file;
  if (String(trackId).indexOf('sc:') === 0) {
    const directUrls = await soundcloudStreamUrls(trackId, '');
    let lastError = null;
    for (const direct of directUrls) {
      try {
        if (direct.indexOf('.m3u8') !== -1) {
          await downloadSoundCloudHlsToMp3(direct, file);
        } else {
          const response = await soundcloudFetch(direct, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36' } });
          if (!response.ok) throw new Error('Не удалось скачать аудио SoundCloud');
          fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
        }
        if (fs.existsSync(file) && fs.statSync(file).size > 100000) return file;
        throw new Error('Аудио SoundCloud слишком маленькое');
      } catch (error) {
        lastError = error;
        try { fs.rmSync(file, { force: true }); } catch (cleanupError) {}
      }
    }
    throw lastError || new Error('SoundCloud не отдал поток этого трека');
  }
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
function findWindowsExecutable(name) {
  if (process.platform !== 'win32') return name;
  const extensions = path.extname(name) ? [''] : ['.exe', '.cmd', '.bat', ''];
  const directories = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.join(directory, name + extension);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return '';
}
function pythonCommandCandidates() {
  const raw = [];
  function add(command, args) {
    if (command && !raw.some(function (item) { return item[0] === command; })) raw.push([command, args || []]);
  }
  const configured = process.env.YANDEXVIBE_PYTHON || '';
  if (configured) {
    if (/python(\.exe)?$/i.test(configured)) add(configured.replace(/python(\.exe)?$/i, 'pythonw$1'), []);
    add(configured, []);
  }
  add('pythonw', []);
  add('pyw', ['-3']);
  add('C:/Users/user/AppData/Local/Programs/Python/Python311/pythonw.exe', []);
  add('python', []);
  add('py', ['-3']);
  add('C:/Users/user/AppData/Local/Programs/Python/Python311/python.exe', []);
  const resolved = [];
  raw.forEach(function (candidate) {
    const command = candidate[0].indexOf('/') !== -1 || candidate[0].indexOf(String.fromCharCode(92)) !== -1 ? (fs.existsSync(candidate[0]) ? candidate[0] : '') : findWindowsExecutable(candidate[0]);
    if (command && !resolved.some(function (item) { return item[0] === command; })) resolved.push([command, candidate[1]]);
  });
  return resolved.length ? resolved : raw;
}
let asrProcessQueue = Promise.resolve();
let activeAsrChild = null;
let activeAsrOwner = '';
function cancelStaleFullAsr(owner) {
  if (activeAsrChild && activeAsrOwner && owner && activeAsrOwner !== String(owner)) {
    try { activeAsrChild.kill(); } catch (error) {}
  }
}
function runProcess(command, args, timeoutMs, owner) {
  const job = asrProcessQueue.then(function () {
    if (owner && latestLyricsTrackId && String(owner) !== latestLyricsTrackId) throw new Error('ASR cancelled');
    return runProcessNow(command, args, timeoutMs, owner);
  });
  asrProcessQueue = job.catch(function () {});
  return job;
}
function runProcessNow(command, args, timeoutMs, owner) {
  return new Promise(function (resolve, reject) {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }) });
    activeAsrChild = child;
    activeAsrOwner = owner ? String(owner) : '';
    let stdout = '';
    let stderr = '';
    let settled = false;
    function finish() { if (activeAsrChild === child) { activeAsrChild = null; activeAsrOwner = ''; } }
    const timer = setTimeout(function () { if (settled) return; settled = true; finish(); try { child.kill(); } catch (error) {} reject(new Error('ASR timeout')); }, timeoutMs);
    child.stdout.on('data', function (data) { stdout += data; });
    child.stderr.on('data', function (data) { stderr += data; if (stderr.length > 8000) stderr = stderr.slice(-8000); });
    child.on('error', function (error) { clearTimeout(timer); finish(); if (!settled) { settled = true; reject(error); } });
    child.on('close', function (code) { clearTimeout(timer); finish(); if (settled) return; settled = true; if (code === 0) resolve({ stdout: stdout, stderr: stderr }); else reject(new Error('ASR failed ' + code + ': ' + stderr.slice(-1200))); });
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

async function runWhisperTranscription(audioFile, language, owner) {
  const dir = alignmentCacheDir();
  const model = process.env.YANDEXVIBE_ASR_MODEL || 'auto';
  const size = fs.existsSync(audioFile) ? fs.statSync(audioFile).size : 0;
  const outFile = path.join(dir, 'asr-v5-' + model + '-' + (language || 'auto') + '-' + hashLyricsText(audioFile + ':' + size) + '.json');
  if (fs.existsSync(outFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      if (cached && Array.isArray(cached.words) && cached.words.length) return { words: cached.words, language: cached.language || language || 'auto', duration: cached.duration || 0 };
    } catch (error) {}
  }
  const script = asrScriptPath();
  const candidates = pythonCommandCandidates().slice(0, 1);
  let lastError = null;
  for (const candidate of candidates) {
    try {
      await runProcess(candidate[0], candidate[1].concat([script, audioFile, outFile, model, language || 'auto']), 180000, owner);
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
    const transcription = await runWhisperTranscription(audioFile, detectLyricsLanguage(result.text), payload.trackId);
    const asrWords = transcription.words;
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
  return ['lrclib', 'genius', 'shazam', 'lyricsovh', 'yandex'].indexOf(result.source) !== -1;
}
function scheduleLyricsAlignment(event, payload, result, cacheKey) {
  const alignKey = String(payload.trackId) + ':' + hashLyricsText(result.text);
  const cached = lyricsAlignmentCache.get(alignKey);
  if (cached) { lyricsCache.set(cacheKey, cached); return cached; }
  attachStreamingAlignment(event, payload, result, cacheKey);
  return Object.assign({}, result, { aligning: true });
}

const streamingAlignmentSessions = new Map();
const completedStreamingAlignments = new BoundedMap(80);
let latestLyricsTrackId = '';
const asrStreamState = { child: null, buffer: '', seq: 0, pending: new Map() };
function stopAsrStream() {
  const pending = Array.from(asrStreamState.pending.values());
  asrStreamState.pending.clear();
  pending.forEach(function (entry) { clearTimeout(entry.timer); entry.reject(new Error('ASR stream restarted')); });
  if (asrStreamState.child) { try { asrStreamState.child.kill(); } catch (error) {} }
  asrStreamState.child = null;
  asrStreamState.buffer = '';
}
function ensureAsrStream() {
  if (asrStreamState.child && !asrStreamState.child.killed) return asrStreamState.child;
  const candidate = pythonCommandCandidates()[0] || ['python', []];
  const child = spawn(candidate[0], candidate[1].concat([asrScriptPath(), '--stream']), { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }) });
  asrStreamState.child = child;
  asrStreamState.buffer = '';
  child.stdout.on('data', function (data) {
    asrStreamState.buffer += data.toString('utf8');
    let index = asrStreamState.buffer.indexOf(String.fromCharCode(10));
    while (index !== -1) {
      const line = asrStreamState.buffer.slice(0, index).trim();
      asrStreamState.buffer = asrStreamState.buffer.slice(index + 1);
      if (line) {
        try {
          const response = JSON.parse(line);
          const entry = asrStreamState.pending.get(response.id);
          if (entry) {
            asrStreamState.pending.delete(response.id);
            clearTimeout(entry.timer);
            if (response.error) entry.reject(new Error(response.error)); else entry.resolve(response);
          }
        } catch (error) {}
      }
      index = asrStreamState.buffer.indexOf(String.fromCharCode(10));
    }
  });
  child.stderr.on('data', function () {});
  child.on('error', function () { if (asrStreamState.child === child) stopAsrStream(); });
  child.on('close', function () { if (asrStreamState.child === child) stopAsrStream(); });
  if (child.stdin) child.stdin.on('error', function () {});
  return child;
}
function requestAsrWindowNow(audioFile, start, end, language, prompt) {
  const child = ensureAsrStream();
  const id = ++asrStreamState.seq;
  return new Promise(function (resolve, reject) {
    const timer = setTimeout(function () { asrStreamState.pending.delete(id); stopAsrStream(); reject(new Error('ASR window timeout')); }, 35000);
    asrStreamState.pending.set(id, { resolve: resolve, reject: reject, timer: timer });
    try {
      child.stdin.write(JSON.stringify({ id: id, audio: audioFile, start: start, end: end, language: language || 'auto', prompt: prompt || '' }) + String.fromCharCode(10));
    } catch (error) {
      asrStreamState.pending.delete(id);
      clearTimeout(timer);
      reject(error);
    }
  });
}
let asrRequestChain = Promise.resolve();
function requestAsrWindow(audioFile, start, end, language, prompt, isCancelled) {
  const run = function () {
    if (isCancelled && isCancelled()) throw new Error('ASR window cancelled');
    return requestAsrWindowNow(audioFile, start, end, language, prompt);
  };
  const result = asrRequestChain.then(run, run);
  asrRequestChain = result.catch(function () {});
  return result;
}
function sendStreamingPayload(session, payload) {
  if (!session || session.cancelled || !session.event || !session.event.sender || session.event.sender.isDestroyed()) return;
  session.event.sender.send('ym:lyrics:aligned', payload);
}
function streamingPrompt(session, start) {
  return '';
}
function mergeStreamingWords(session, words, windowStart, windowEnd, duration) {
  (words || []).forEach(function (word) {
    const normalized = normalizeAlignWord(word && word.word);
    if (!normalized) return;
    const start = Number(word.start) || 0;
    const end = Math.max(start + 0.05, Number(word.end) || start + 0.2);
    const coreStart = Number.isFinite(windowStart) && windowStart > 0 ? windowStart + 1.5 : 0;
    const coreEnd = Number.isFinite(windowStart) && Number.isFinite(windowEnd) && (!duration || windowEnd < duration - 0.5) ? windowStart + 9.5 : Infinity;
    if (start < coreStart - 0.05 || start >= coreEnd) return;
    const probability = Number(word.probability) || 0;
    if (probability > 0 && probability < 0.03) return;
    const existing = session.asrWords.filter(function (item) { return item._windowStart !== windowStart && item._norm === normalized && Math.abs(item.start - start) < 0.9; }).sort(function (a, b) { return Math.abs(a.start - start) - Math.abs(b.start - start); })[0];
    if (existing) {
      if (probability > (existing.probability || 0)) { existing.word = String(word.word).trim(); existing.start = start; existing.end = end; existing.probability = probability; existing._windowStart = windowStart; }
      return;
    }
    session.asrWords.push({ word: String(word.word).trim(), start: start, end: end, probability: probability, _norm: normalized, _windowStart: windowStart });
  });
  session.asrWords.sort(function (a, b) { return a.start - b.start; });
}
function sendStreamingPartial(session, coveredUntil) {
  if (!session || session.cancelled || !session.result) return;
  session.coveredUntil = Math.max(session.coveredUntil || 0, coveredUntil || 0);
  if (!session.result.text) {
    const text = buildWhisperLrc(session.asrWords);
    if (text) { session.partialSent = true; sendStreamingPayload(session, { trackId: session.payload.trackId, text: text, source: 'whisper', partialText: true, coveredUntil: session.coveredUntil, confidence: 1 }); }
    return;
  }
  if (!session.flat || !session.flat.length) return;
  const cleanAsr = session.asrWords.map(function (word) {
    const start = Math.max(0, word.start - 0.07);
    return { word: word.word, start: start, end: Math.max(start + 0.08, word.end - 0.03), probability: word.probability };
  }).sort(function (a, b) { return a.start - b.start; });
  if (cleanAsr.length < 3) return;
  let contiguousWindows = 0;
  while (session.done && session.done.has(contiguousWindows)) contiguousWindows++;
  const contiguousUntil = contiguousWindows ? contiguousWindows * 8 + 3 : Math.max(coveredUntil || 0, session.coveredUntil || 0);
  let limit = session.flat.length;
  if (session.duration > 30) limit = Math.min(limit, Math.ceil(session.flat.length * (contiguousUntil + 8) / session.duration) + 30);
  const flat = session.flat.slice(0, Math.max(10, limit));
  const lyricWords = flat.map(function (item) { return item.text; });
  const expectedTimes = flat.map(function (item) { return item.expected; });
  const alignOptions = { strongTimePrior: Boolean(session.result && session.result.synced) };
  const aligned = alignWithTimePrior(lyricWords, cleanAsr, expectedTimes, alignOptions);
  const requiredMatches = Math.max(6, Math.min(Math.ceil(flat.length * 0.3), Math.ceil(cleanAsr.length * 0.35)));
  if (aligned.matched < requiredMatches || aligned.simSum / Math.max(1, aligned.matched) < 0.58) return;
  const times = assignTimesFromMatches(lyricWords, aligned.matches, session.duration || 0, expectedTimes, alignOptions);
  if (!times) return;
  const matchedIndices = Array.from(aligned.matches.keys()).sort(function (a, b) { return a - b; });
  const indexSet = new Set(matchedIndices);
  for (let i = 0; i + 1 < matchedIndices.length; i++) {
    const first = matchedIndices[i];
    const second = matchedIndices[i + 1];
    if (second - first <= 4 && times[second].start - times[first].start <= 6) {
      for (let index = first + 1; index < second; index++) indexSet.add(index);
    }
  }
  const indices = Array.from(indexSet).sort(function (a, b) { return a - b; });
  const wordTimes = indices.map(function (i) { return { line: flat[i].line, word: flat[i].word, start: times[i].start, end: times[i].end }; });
  session.partialSent = true;
  sendStreamingPayload(session, { trackId: session.payload.trackId, partial: true, wordTimes: wordTimes, coveredUntil: contiguousWindows ? contiguousUntil : 0, confidence: aligned.matched / session.flat.length });
}
function buildPartialEnhanced(session) {
  if (!session || !session.result || !session.result.text || !session.flat || !session.flat.length || !session.asrWords || session.asrWords.length < 3) return null;
  const cleanAsr = session.asrWords.map(function (word) { const start = Math.max(0, word.start - 0.07); return { word: word.word, start: start, end: Math.max(start + 0.08, word.end - 0.03), probability: word.probability }; }).sort(function (a, b) { return a.start - b.start; });
  const lyricWords = session.flat.map(function (item) { return item.text; });
  const expectedTimes = session.flat.map(function (item) { return item.expected; });
  const alignOptions = { strongTimePrior: Boolean(session.result && session.result.synced) };
  const aligned = alignWithTimePrior(lyricWords, cleanAsr, expectedTimes, alignOptions);
  if (aligned.matched < Math.max(8, Math.ceil(lyricWords.length * 0.35)) || aligned.simSum / Math.max(1, aligned.matched) < 0.55) return null;
  const times = assignTimesFromMatches(lyricWords, aligned.matches, session.duration || 0, expectedTimes, alignOptions);
  if (!times) return null;
  return { text: buildEnhancedLrc(session.parsed.lines, times), source: session.result.source, synced: true, wordSynced: true, aligned: true, confidence: aligned.matched / session.flat.length };
}
async function fallbackStreamingSession(session) {
  if (!session || session.cancelled || !session.result || session.fallbackTried) return;
  session.fallbackTried = true;
  try {
    let enhanced = null;
    const earlyPartial = buildPartialEnhanced(session);
    if (earlyPartial) sendStreamingPayload(session, { trackId: session.payload.trackId, text: earlyPartial.text, source: earlyPartial.source, partialText: true, coveredUntil: session.duration || 999, confidence: earlyPartial.confidence || 0 });
    if (session.result.text) enhanced = await alignExternalLyrics(session.payload, session.result);
    else {
      const audioFile = session.audioFile || await downloadAudioForAlignment(session.payload.token, session.payload.trackId);
      const transcription = await runWhisperTranscription(audioFile, 'auto', session.key);
      const text = buildWhisperLrc(transcription.words);
      if (text) enhanced = { text: text, source: 'whisper', synced: true, wordSynced: true, aligned: true, confidence: 1 };
    }
    if (session.cancelled) return;
    if (!enhanced) throw new Error('alignment fallback empty');
    completedStreamingAlignments.set(session.key, enhanced);
    if (session.cacheKey) lyricsCache.set(session.cacheKey, enhanced);
    sendStreamingPayload(session, { trackId: session.payload.trackId, text: enhanced.text, source: enhanced.source, synced: true, wordSynced: true, confidence: enhanced.confidence || 0 });
  } catch (error) {
    const partial = buildPartialEnhanced(session);
    if (partial) {
      completedStreamingAlignments.set(session.key, partial);
      if (session.cacheKey) lyricsCache.set(session.cacheKey, partial);
      sendStreamingPayload(session, { trackId: session.payload.trackId, text: partial.text, source: partial.source, synced: true, wordSynced: true, confidence: partial.confidence || 0 });
    } else sendStreamingPayload(session, { trackId: session.payload.trackId, failed: true });
  } finally {
    streamingAlignmentSessions.delete(session.key);
  }
}
async function finalizeStreamingSession(session) {
  if (!session || session.cancelled || !session.result || session.finalizing) return;
  session.finalizing = true;
  try {
    let enhanced = null;
    if (session.result.text) {
      const aligned = alignLyricsWithAsr(session.result.text, Boolean(session.result.synced), session.asrWords, session.duration || 0);
      if (aligned) enhanced = { text: aligned.text, source: session.result.source, synced: true, wordSynced: true, aligned: true, confidence: aligned.confidence };
      if (!enhanced) enhanced = buildPartialEnhanced(session);
    } else {
      const text = buildWhisperLrc(session.asrWords);
      if (text) enhanced = { text: text, source: 'whisper', synced: true, wordSynced: true, aligned: true, confidence: 1 };
    }
    if (!enhanced) throw new Error('streaming alignment empty');
    completedStreamingAlignments.set(session.key, enhanced);
    if (session.cacheKey) lyricsCache.set(session.cacheKey, enhanced);
    sendStreamingPayload(session, { trackId: session.payload.trackId, text: enhanced.text, source: enhanced.source, synced: true, wordSynced: true, confidence: enhanced.confidence || 0 });
    streamingAlignmentSessions.delete(session.key);
  } catch (error) {
    session.finalizing = false;
    await fallbackStreamingSession(session);
  }
}
async function runStreamingSession(session) {
  try {
    session.audioFile = await downloadAudioForAlignment(session.payload.token, session.payload.trackId);
    const step = 8;
    const length = 11;
    while (!session.cancelled) {
      const duration = session.duration > 0 ? session.duration : 600;
      const total = Math.max(1, Math.ceil(duration / step));
      if (session.done.size >= total) break;
      let preferred = Math.floor(Math.max(0, (session.currentTime || 0) - 2) / step);
      preferred = Math.max(0, Math.min(total - 1, preferred));
      let windowIndex = -1;
      for (let i = preferred; i < total; i++) if (!session.done.has(i)) { windowIndex = i; break; }
      if (windowIndex < 0) for (let i = 0; i < total; i++) if (!session.done.has(i)) { windowIndex = i; break; }
      if (windowIndex < 0) break;
      const start = windowIndex * step;
      const end = Math.min(duration, start + length);
      let response;
      try { response = await requestAsrWindow(session.audioFile, start, end, session.language || 'auto', streamingPrompt(session, start), function () { return session.cancelled; }); }
      catch (windowError) { if (session.cancelled) return; response = await requestAsrWindow(session.audioFile, start, end, session.language || 'auto', streamingPrompt(session, start), function () { return session.cancelled; }); }
      if (session.cancelled) return;
      if (Number(response.duration) > 0) session.duration = Number(response.duration);
      if (response.language && session.language === 'auto' && Number(response.language_probability) >= 0.6) session.language = response.language;
      mergeStreamingWords(session, response.words, start, end, session.duration || Number(response.duration) || 0);
      session.done.add(windowIndex);
      sendStreamingPartial(session, end);
    }
    session.finished = true;
    if (session.result) await finalizeStreamingSession(session);
  } catch (error) {
    if (!session.cancelled) {
      session.failed = true;
      if (session.result) await fallbackStreamingSession(session);
    }
  }
}
function ensureStreamingSession(event, payload) {
  const key = String(payload.trackId);
  cancelStaleFullAsr(key);
  if (completedStreamingAlignments.has(key)) return null;
  Array.from(streamingAlignmentSessions.values()).forEach(function (session) {
    if (session.key !== key) { session.cancelled = true; streamingAlignmentSessions.delete(session.key); }
  });
  let session = streamingAlignmentSessions.get(key);
  if (session && !session.cancelled) {
    session.event = event;
    session.payload = Object.assign({}, session.payload, payload);
    if (Number(payload.currentTime) >= 0) session.currentTime = Number(payload.currentTime) || 0;
    return session;
  }
  let duration = Number(payload.duration) || 0;
  if (duration > 10000) duration = duration / 1000;
  session = { key: key, event: event, payload: payload, result: null, cacheKey: '', currentTime: Number(payload.currentTime) || 0, duration: duration > 0 ? duration : 0, language: 'auto', asrWords: [], done: new Set(), coveredUntil: 0, cancelled: false, finished: false, failed: false, finalizing: false, fallbackTried: false, parsed: null, flat: [] };
  streamingAlignmentSessions.set(key, session);
  runStreamingSession(session);
  return session;
}
function attachStreamingAlignment(event, payload, result, cacheKey) {
  const key = String(payload.trackId);
  if (latestLyricsTrackId && key !== latestLyricsTrackId) return;
  const completed = completedStreamingAlignments.get(key);
  if (completed) {
    if (cacheKey) lyricsCache.set(cacheKey, completed);
    if (event.sender && !event.sender.isDestroyed()) event.sender.send('ym:lyrics:aligned', { trackId: payload.trackId, text: completed.text, source: completed.source, synced: true, wordSynced: true, confidence: completed.confidence || 0 });
    return;
  }
  const session = ensureStreamingSession(event, payload);
  if (!session) return;
  session.result = result;
  session.cacheKey = cacheKey || session.cacheKey;
  if (result && result.text) {
    session.parsed = parseLyricLinesForAlignment(result.text, Boolean(result.synced));
    session.flat = [];
    const expectedTimes = expectedLyricTimes(session.parsed, session.duration || Number(payload.duration) || 0);
    let flatIndex = 0;
    session.parsed.lines.forEach(function (line, lineIndex) {
      (line.words || []).forEach(function (word, wordIndex) { session.flat.push({ line: lineIndex, word: wordIndex, text: word, expected: expectedTimes[flatIndex++] }); });
    });
    const detected = detectLyricsLanguage(result.text);
    if (detected !== 'auto') session.language = detected;
  }
  if (session.finished) finalizeStreamingSession(session);
  else if (session.failed) fallbackStreamingSession(session);
  else sendStreamingPartial(session, session.coveredUntil || 0);
}
ipcMain.handle('ym:lyrics:prime', async (event, payload) => {
  if (payload && payload.trackId && (payload.token || String(payload.trackId).indexOf('sc:') === 0)) { latestLyricsTrackId = String(payload.trackId); cancelStaleFullAsr(latestLyricsTrackId); ensureStreamingSession(event, payload); }
  return true;
});
ipcMain.on('ym:lyrics:position', function (event, payload) {
  if (!payload) return;
  if (payload.trackId) latestLyricsTrackId = String(payload.trackId);
  const session = streamingAlignmentSessions.get(String(payload.trackId));
  if (session) session.currentTime = Math.max(0, Number(payload.currentTime) || 0);
});
ipcMain.on('ym:lyrics:cancel-prime', function (event, payload) {
  if (!payload) return;
  const key = String(payload.trackId);
  const session = streamingAlignmentSessions.get(key);
  if (session && !session.result) {
    session.cancelled = true;
    streamingAlignmentSessions.delete(key);
  }
});

const whisperFallbackJobs = new Map();
function scheduleWhisperFallback(event, payload, cacheKey) {
  attachStreamingAlignment(event, payload, { text: '', source: 'whisper', synced: true }, cacheKey);
}

function withLyricsTimeout(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms))
  ]);
}

ipcMain.handle('ym:lyrics', async (event, payload) => {
  if (!payload || !payload.trackId || (!payload.token && String(payload.trackId).indexOf('sc:') !== 0)) throw new Error('Не указан трек');
  latestLyricsTrackId = String(payload.trackId);
  cancelStaleFullAsr(latestLyricsTrackId);
  const cacheKey = [String(payload.trackId), String(payload.title || '').toLowerCase(), String(payload.artist || '').toLowerCase(), Math.round(Number(payload.duration) || 0)].join('|');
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
  const lrclibPromise = withLyricsTimeout(fetchLrclibLyrics(payload.title, payload.artist, payload.duration), 4000, null);
  const plainPromise = payload.token ? withLyricsTimeout(yandexLyrics(payload.token, payload.trackId, 'TEXT'), 3000, '') : Promise.resolve('');
  const geniusPromise = withLyricsTimeout(fetchGeniusLyrics(payload.title, payload.artist), 4000, '');
  const shazamPromise = withLyricsTimeout(fetchShazamLyrics(payload.title, payload.artist), 3000, '');
  const ovhPromise = withLyricsTimeout(fetchLyricsOvh(payload.title, payload.artist), 3000, '');
  const lrc = payload.token ? await withLyricsTimeout(yandexLyrics(payload.token, payload.trackId, 'LRC'), 3000, '') : '';
  if (lrc && lrc.indexOf('[') !== -1 && lrc.indexOf(':') !== -1) return remember({ text: lrc, source: 'yandex', synced: true });
  const fast = await Promise.race([
    lrclibPromise.then(function (r) { return r && r.synced ? { text: r.text, source: 'lrclib', synced: true } : new Promise(function () {}); }),
    plainPromise.then(function (t) { return t && t.trim() ? new Promise(function (resolve) { setTimeout(function () { resolve({ text: t, source: 'yandex', synced: false }); }, 650); }) : new Promise(function () {}); }),
    new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 2500); })
  ]);
  if (fast) return remember(fast);
  const results = await Promise.all([lrclibPromise, plainPromise, geniusPromise, shazamPromise, ovhPromise]);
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
  scheduleWhisperFallback(event, payload, cacheKey);
  return { text: '', source: 'whisper', synced: true, aligning: true };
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
  const iconPath = [path.join(__dirname, 'build', 'icon.ico'), path.join(process.resourcesPath || '', 'build', 'icon.ico')].find(function (candidate) { return fs.existsSync(candidate); });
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
    icon: iconPath,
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

const singleInstanceLock = app.isPackaged ? app.requestSingleInstanceLock() : true;
if (!singleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
app.whenReady().then(function () { createWindow(); setTimeout(function () { try { ensureAsrStream(); } catch (error) {} }, 1200); setTimeout(autoUpdateOnStartup, 5000); setInterval(autoUpdateOnStartup, 6 * 60 * 60 * 1000); });
}
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
