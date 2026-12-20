const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const updateCore = require('./update-core');

try { app.setPath('userData', path.join(app.getPath('appData'), 'YandexMusicNeo')); } catch (error) {}
if (!app.isPackaged) {
  try { app.commandLine.appendSwitch('no-sandbox'); } catch (error) {}
}
try { app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); } catch (error) {}

function updateRoot() { return path.join(app.getPath('userData'), 'updates'); }
function pointerPath() { return path.join(updateRoot(), 'current.json'); }
function readPointer() {
  try { return updateCore.validatePointer(JSON.parse(fs.readFileSync(pointerPath(), 'utf8'))); }
  catch (error) { return null; }
}
function writePointer(pointer) {
  fs.mkdirSync(updateRoot(), { recursive: true });
  const target = pointerPath();
  const temporary = target + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(temporary, JSON.stringify(pointer, null, 2) + '\n', 'utf8');
  fs.renameSync(temporary, target);
}
function removePointer() {
  try { fs.unlinkSync(pointerPath()); } catch (error) {}
}
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function validateVersion(version, files) {
  const directory = path.join(updateRoot(), 'versions', version);
  for (const entry of files) {
    const file = path.join(directory, 'files', entry.path);
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size !== entry.size || sha256File(file) !== entry.sha256) {
      throw new Error('Повреждённый файл обновления ' + entry.path);
    }
  }
  return directory;
}
function rollback(pointer) {
  if (pointer && pointer.previous) {
    try {
      validateVersion(pointer.previous.version, pointer.previous.files);
      const restored = {
        version: pointer.previous.version,
        files: pointer.previous.files,
        previous: null,
        pending: false,
        attempts: 0,
        rolledBackFrom: pointer.version,
        installedAt: pointer.installedAt || null
      };
      writePointer(restored);
      return restored;
    } catch (error) {}
  }
  removePointer();
  return null;
}
function selectOverlay() {
  let pointer = readPointer();
  if (!pointer) return null;
  if (updateCore.compareVersions(pointer.version, app.getVersion()) <= 0) { removePointer(); return null; }
  if (pointer.pending && Number(pointer.attempts || 0) >= 2) pointer = rollback(pointer);
  if (!pointer) return null;
  let directory;
  try {
    directory = validateVersion(pointer.version, pointer.files);
  } catch (error) {
    pointer = rollback(pointer);
    if (!pointer) return null;
    directory = validateVersion(pointer.version, pointer.files);
  }
  if (pointer.pending) {
    pointer.attempts = Number(pointer.attempts || 0) + 1;
    writePointer(pointer);
  }
  process.env.YANDEXVIBE_OVERLAY_DIR = directory;
  process.env.YANDEXVIBE_OVERLAY_VERSION = pointer.version;
  return path.join(directory, 'files', 'app-main.js');
}

let selected = null;
try { selected = (process.env.YANDEXVIBE_DISABLE_OVERLAY === '1' || !app.isPackaged) ? null : selectOverlay(); } catch (error) { selected = null; }
try {
  require(selected || path.join(__dirname, 'app-main.js'));
} catch (error) {
  if (!selected) throw error;
  try { rollback(readPointer()); } catch (rollbackError) {}
  delete process.env.YANDEXVIBE_OVERLAY_DIR;
  delete process.env.YANDEXVIBE_OVERLAY_VERSION;
  require(path.join(__dirname, 'app-main.js'));
}
