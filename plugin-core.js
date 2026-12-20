const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MAX_ARCHIVE_BYTES = 30 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 200;
const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SETTING_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const ASSET_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg'
};
const CRC_TABLE = (function () {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function fail(message) { throw new Error(message); }
function isPlainObject(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function cleanText(value, maxLength, fallback) {
  if (value === undefined || value === null) return fallback || '';
  return String(value).trim().slice(0, maxLength);
}
function normalizeArchivePath(value, label) {
  if (typeof value !== 'string') fail(label + ' указан неправильно.');
  const normalized = value.trim().split(String.fromCharCode(92)).join('/');
  if (!normalized || normalized.charAt(0) === '/' || /^[a-zA-Z]:/.test(normalized)) fail(label + ' указан неправильно.');
  const segments = normalized.split('/');
  if (segments.some(function (segment) { return !segment || segment === '.' || segment === '..'; })) fail(label + ' указан неправильно.');
  return segments.join('/');
}
function parseZip(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) fail('Архив плагина пустой.');
  if (buffer.length > MAX_ARCHIVE_BYTES) fail('Архив плагина слишком большой.');
  let eocd = -1;
  const searchStart = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= searchStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail('Архив плагина повреждён или имеет неподдерживаемый формат.');
  const disk = buffer.readUInt16LE(eocd + 4);
  const centralDisk = buffer.readUInt16LE(eocd + 6);
  const entries = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (disk || centralDisk || entries > MAX_FILES || centralOffset + centralSize > eocd) fail('Архив плагина повреждён или содержит слишком много файлов.');
  const files = new Map();
  let offset = centralOffset;
  let totalBytes = 0;
  for (let index = 0; index < entries; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) fail('Архив плагина повреждён.');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const expectedCrc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttributes = buffer.readUInt32LE(offset + 38);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    const nextOffset = nameEnd + extraLength + commentLength;
    if (nextOffset > buffer.length) fail('Архив плагина повреждён.');
    const rawName = buffer.subarray(nameStart, nameEnd).toString('utf8');
    if (flags & 1) fail('Зашифрованные архивы плагинов не поддерживаются.');
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || uncompressedSize > MAX_FILE_BYTES) fail('Файл внутри архива плагина слишком большой.');
    const unixMode = (externalAttributes >>> 16) & 0o170000;
    if (unixMode === 0o120000) fail('Ссылки внутри архива плагина не поддерживаются.');
    const slashName = rawName.split(String.fromCharCode(92)).join('/');
    const isDirectory = slashName.charAt(slashName.length - 1) === '/';
    const pathWithoutSlash = isDirectory ? slashName.slice(0, -1) : slashName;
    if (!pathWithoutSlash) { offset = nextOffset; continue; }
    const normalized = normalizeArchivePath(pathWithoutSlash, 'Путь файла в архиве');
    if (files.has(normalized)) fail('В архиве плагина повторяются файлы.');
    if (isDirectory) { offset = nextOffset; continue; }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) fail('Архив плагина повреждён.');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) fail('Архив плагина повреждён.');
    const compressed = buffer.subarray(dataStart, dataEnd);
    let content;
    if (method === 0) content = Buffer.from(compressed);
    else if (method === 8) {
      try { content = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_FILE_BYTES + 1 }); }
      catch (error) { fail('Архив плагина повреждён или файл внутри него слишком большой.'); }
    } else fail('Архив плагина использует неподдерживаемое сжатие.');
    if (content.length !== uncompressedSize || crc32(content) !== expectedCrc) fail('Архив плагина повреждён.');
    totalBytes += content.length;
    if (totalBytes > MAX_TOTAL_BYTES) fail('Распакованный плагин слишком большой.');
    files.set(normalized, content);
    if (files.size > MAX_FILES) fail('В архиве плагина слишком много файлов.');
    offset = nextOffset;
  }
  return files;
}
function findPluginFiles(files) {
  const candidates = [];
  files.forEach(function (content, name) {
    const parts = name.split('/');
    if (parts[parts.length - 1] === 'plugin.json') candidates.push(name);
  });
  if (!candidates.length) fail('В архиве нет plugin.json.');
  candidates.sort(function (a, b) { return a.split('/').length - b.split('/').length || a.localeCompare(b); });
  if (candidates.length > 1 && candidates[0].split('/').length === candidates[1].split('/').length) fail('В архиве несколько plugin.json на одном уровне.');
  const manifestPath = candidates[0];
  const prefix = manifestPath.slice(0, manifestPath.length - 'plugin.json'.length);
  const result = new Map();
  files.forEach(function (content, name) {
    const parts = name.split('/');
    if (parts[0] === '__MACOSX' || parts[parts.length - 1] === '.DS_Store') return;
    if (prefix && name.indexOf(prefix) !== 0) fail('Все файлы плагина должны лежать рядом с plugin.json.');
    const relative = name.slice(prefix.length);
    if (relative) result.set(relative, content);
  });
  return result;
}
function sanitizeOptions(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  value.slice(0, 100).forEach(function (item) {
    let optionValue = '';
    let label = '';
    if (isPlainObject(item)) {
      optionValue = cleanText(item.value, 100, '');
      label = cleanText(item.label, 120, optionValue);
    } else {
      optionValue = cleanText(item, 100, '');
      label = optionValue;
    }
    if (optionValue && !result.some(function (option) { return option.value === optionValue; })) result.push({ value: optionValue, label: label || optionValue });
  });
  return result;
}
function sanitizeSettingsSchema(value) {
  let entries = [];
  if (Array.isArray(value)) entries = value;
  else if (isPlainObject(value)) {
    entries = Object.keys(value).map(function (key) {
      return isPlainObject(value[key]) ? Object.assign({ key: key }, value[key]) : { key: key, default: value[key] };
    });
  }
  const allowedTypes = ['boolean', 'text', 'number', 'range', 'select', 'color'];
  const seen = new Set();
  const result = [];
  entries.slice(0, 100).forEach(function (raw) {
    if (!isPlainObject(raw)) return;
    const key = cleanText(raw.key, 64, '');
    if (!SETTING_KEY_PATTERN.test(key) || seen.has(key)) return;
    seen.add(key);
    const type = allowedTypes.indexOf(raw.type) === -1 ? 'text' : raw.type;
    const definition = {
      key: key,
      label: cleanText(raw.label, 120, key),
      description: cleanText(raw.description, 300, ''),
      type: type
    };
    if (type === 'boolean') definition.default = Boolean(raw.default);
    else if (type === 'number' || type === 'range') {
      let min = Number(raw.min);
      let max = Number(raw.max);
      let step = Number(raw.step);
      if (!Number.isFinite(min)) min = type === 'range' ? 0 : -1000000;
      if (!Number.isFinite(max)) max = type === 'range' ? 100 : 1000000;
      if (min > max) { const swap = min; min = max; max = swap; }
      if (!Number.isFinite(step) || step <= 0) step = 1;
      let defaultValue = Number(raw.default);
      if (!Number.isFinite(defaultValue)) defaultValue = min;
      definition.min = min;
      definition.max = max;
      definition.step = step;
      definition.default = Math.min(max, Math.max(min, defaultValue));
    } else if (type === 'select') {
      definition.options = sanitizeOptions(raw.options);
      if (!definition.options.length) return;
      const defaultValue = cleanText(raw.default, 100, definition.options[0].value);
      definition.default = definition.options.some(function (option) { return option.value === defaultValue; }) ? defaultValue : definition.options[0].value;
    } else if (type === 'color') {
      definition.default = COLOR_PATTERN.test(String(raw.default || '')) ? String(raw.default) : '#ffcc00';
    } else definition.default = cleanText(raw.default, 5000, '');
    result.push(definition);
  });
  return result;
}
function sanitizeSettingValue(definition, value) {
  if (definition.type === 'boolean') return Boolean(value);
  if (definition.type === 'number' || definition.type === 'range') {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(definition.max, Math.max(definition.min, number)) : definition.default;
  }
  if (definition.type === 'select') {
    const selected = cleanText(value, 100, definition.default);
    return definition.options.some(function (option) { return option.value === selected; }) ? selected : definition.default;
  }
  if (definition.type === 'color') return COLOR_PATTERN.test(String(value || '')) ? String(value) : definition.default;
  return cleanText(value, 5000, definition.default);
}
function mergeSettings(schema, stored) {
  const result = {};
  schema.forEach(function (definition) { result[definition.key] = definition.default; });
  if (!isPlainObject(stored)) return result;
  if (!schema.length) {
    const encoded = JSON.stringify(stored);
    if (encoded.length > 100000) fail('Настройки плагина слишком большие.');
    return JSON.parse(encoded);
  }
  schema.forEach(function (definition) {
    if (Object.prototype.hasOwnProperty.call(stored, definition.key)) result[definition.key] = sanitizeSettingValue(definition, stored[definition.key]);
  });
  return result;
}
function validateManifest(raw, fileNames) {
  if (!isPlainObject(raw)) fail('plugin.json должен содержать объект с описанием плагина.');
  const id = cleanText(raw.id, 64, '').toLowerCase();
  if (!PLUGIN_ID_PATTERN.test(id)) fail('В plugin.json нужен id из латинских букв, цифр, точек, дефисов и подчёркиваний.');
  const version = cleanText(raw.version, 40, '1.0.0');
  if (!/^[0-9]+([.][0-9]+){0,3}([-.+][a-zA-Z0-9.-]+)?$/.test(version)) fail('В plugin.json указана неподдерживаемая версия.');
  const apiVersion = Number(raw.apiVersion || 1);
  if (apiVersion !== 1) fail('Плагин требует неподдерживаемую версию API.');
  let main = '';
  if (raw.main) main = normalizeArchivePath(String(raw.main), 'Главный файл плагина');
  else if (!fileNames || fileNames.has('index.js')) main = 'index.js';
  if (main && (path.posix.extname(main) !== '.js' || (fileNames && !fileNames.has(main)))) fail('Главный JavaScript-файл плагина не найден в архиве.');
  let style = '';
  if (raw.style) style = normalizeArchivePath(String(raw.style), 'Файл стилей плагина');
  else if (fileNames && fileNames.has('style.css')) style = 'style.css';
  if (style && (path.posix.extname(style) !== '.css' || (fileNames && !fileNames.has(style)))) fail('CSS-файл плагина не найден в архиве.');
  if (!main && !style) fail('В плагине нужен JavaScript-файл, CSS-файл или оба файла сразу.');
  let icon = '';
  if (raw.icon) {
    icon = normalizeArchivePath(String(raw.icon), 'Иконка плагина');
    if (!ASSET_TYPES[path.posix.extname(icon).toLowerCase()] || (fileNames && !fileNames.has(icon))) fail('Иконка плагина не найдена в архиве.');
  }
  const capabilities = Array.isArray(raw.capabilities) ? raw.capabilities.slice(0, 20).map(function (item) { return cleanText(item, 80, ''); }).filter(Boolean) : [];
  return {
    id: id,
    name: cleanText(raw.name, 100, id),
    version: version,
    description: cleanText(raw.description, 500, ''),
    author: cleanText(raw.author, 100, ''),
    homepage: cleanText(raw.homepage, 300, ''),
    apiVersion: apiVersion,
    main: main,
    style: style,
    icon: icon,
    capabilities: capabilities,
    settingsSchema: sanitizeSettingsSchema(raw.settings)
  };
}
function collectFiles(directory, base, output) {
  const entries = fs.readdirSync(directory, { withFileTypes: true }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  entries.forEach(function (entry) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) collectFiles(fullPath, base, output);
    else if (entry.isFile()) output.push(path.relative(base, fullPath).split(path.sep).join('/'));
  });
  return output;
}
function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { return null; }
}
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temporary, file);
}
function createPluginService(root, fallbackRoots) {
  let activeRoot = root;
  let installedRoot = path.join(activeRoot, 'installed');
  let registryPath = path.join(activeRoot, 'registry.json');
  let storageReady = false;
  function probeRoot(candidate) {
    let probeDir = '';
    try {
      const installed = path.join(candidate, 'installed');
      fs.mkdirSync(installed, { recursive: true });
      probeDir = path.join(installed, '.write-probe-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'));
      fs.mkdirSync(probeDir);
      const probeFile = path.join(probeDir, 'probe.txt');
      fs.writeFileSync(probeFile, 'ok');
      fs.renameSync(probeFile, path.join(probeDir, 'renamed.txt'));
      const renamedDir = probeDir + '-renamed';
      fs.renameSync(probeDir, renamedDir);
      probeDir = renamedDir;
      fs.rmSync(probeDir, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (probeDir) {
        try { fs.rmSync(probeDir, { recursive: true, force: true }); } catch (cleanupError) {}
      }
      return false;
    }
  }
  function migrateStorage(fromRoot, toRoot) {
    try {
      const fromInstalled = path.join(fromRoot, 'installed');
      const toInstalled = path.join(toRoot, 'installed');
      fs.mkdirSync(toInstalled, { recursive: true });
      if (fs.existsSync(fromInstalled)) {
        fs.readdirSync(fromInstalled, { withFileTypes: true }).forEach(function (entry) {
          if (!entry.isDirectory() || !PLUGIN_ID_PATTERN.test(entry.name)) return;
          const destination = path.join(toInstalled, entry.name);
          if (!fs.existsSync(destination)) fs.cpSync(path.join(fromInstalled, entry.name), destination, { recursive: true });
        });
      }
      const sourceRegistry = readJsonFile(path.join(fromRoot, 'registry.json'));
      if (isPlainObject(sourceRegistry) && isPlainObject(sourceRegistry.plugins)) {
        const destinationRegistryPath = path.join(toRoot, 'registry.json');
        const destinationRegistry = readJsonFile(destinationRegistryPath);
        const merged = isPlainObject(destinationRegistry) && isPlainObject(destinationRegistry.plugins) ? destinationRegistry : { plugins: {} };
        let changed = false;
        Object.keys(sourceRegistry.plugins).forEach(function (id) {
          if (!Object.prototype.hasOwnProperty.call(merged.plugins, id)) {
            merged.plugins[id] = sourceRegistry.plugins[id];
            changed = true;
          }
        });
        if (changed) writeJsonAtomic(destinationRegistryPath, merged);
      }
    } catch (error) {}
  }
  function ensureStorage() {
    if (storageReady) {
      fs.mkdirSync(installedRoot, { recursive: true });
      return;
    }
    const candidates = [];
    [root].concat(Array.isArray(fallbackRoots) ? fallbackRoots : []).forEach(function (candidate) {
      if (candidate && candidates.indexOf(candidate) === -1) candidates.push(candidate);
    });
    for (const candidate of candidates) {
      if (!probeRoot(candidate)) continue;
      if (candidate !== root) migrateStorage(root, candidate);
      activeRoot = candidate;
      installedRoot = path.join(activeRoot, 'installed');
      registryPath = path.join(activeRoot, 'registry.json');
      storageReady = true;
      return;
    }
    fail('Не удалось найти доступную для записи папку плагинов.');
  }
  function readRegistry() {
    ensureStorage();
    const parsed = readJsonFile(registryPath);
    if (!isPlainObject(parsed) || !isPlainObject(parsed.plugins)) return { plugins: {} };
    return parsed;
  }
  function writeRegistry(registry) {
    ensureStorage();
    writeJsonAtomic(registryPath, registry);
  }
  function pluginDir(id) {
    if (!PLUGIN_ID_PATTERN.test(String(id || ''))) fail('Некорректный идентификатор плагина.');
    const directory = path.resolve(installedRoot, id);
    if (path.dirname(directory) !== path.resolve(installedRoot)) fail('Некорректный идентификатор плагина.');
    return directory;
  }
  function readManifest(id) {
    const directory = pluginDir(id);
    const manifestFile = path.join(directory, 'plugin.json');
    if (!fs.existsSync(manifestFile)) fail('Плагин не найден.');
    let raw;
    try { raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); }
    catch (error) { fail('plugin.json повреждён.'); }
    const fileNames = new Set(collectFiles(directory, directory, []));
    const manifest = validateManifest(raw, fileNames);
    if (manifest.id !== id) fail('Идентификатор плагина не совпадает с папкой установки.');
    return { directory: directory, manifest: manifest, fileNames: fileNames };
  }
  function assetDataUrl(directory, relative) {
    const mime = ASSET_TYPES[path.posix.extname(relative).toLowerCase()];
    if (!mime) return '';
    const file = path.join(directory, relative);
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) return '';
    return 'data:' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
  }
  function summary(id, registry) {
    const installed = readManifest(id);
    const manifest = installed.manifest;
    const state = isPlainObject(registry.plugins[id]) ? registry.plugins[id] : {};
    const enabled = state.enabled !== false;
    const result = Object.assign({}, manifest, {
      enabled: enabled,
      settings: mergeSettings(manifest.settingsSchema, state.settings),
      installedAt: state.installedAt || null,
      updatedAt: state.updatedAt || null,
      code: '',
      css: '',
      assets: {},
      iconDataUrl: manifest.icon ? assetDataUrl(installed.directory, manifest.icon) : '',
      error: ''
    });
    if (enabled) {
      if (manifest.main) result.code = fs.readFileSync(path.join(installed.directory, manifest.main), 'utf8');
      if (manifest.style) result.css = fs.readFileSync(path.join(installed.directory, manifest.style), 'utf8');
      let assetBytes = 0;
      installed.fileNames.forEach(function (relative) {
        const mime = ASSET_TYPES[path.posix.extname(relative).toLowerCase()];
        if (!mime) return;
        const file = path.join(installed.directory, relative);
        const size = fs.statSync(file).size;
        if (size > 5 * 1024 * 1024 || assetBytes + size > 15 * 1024 * 1024) return;
        assetBytes += size;
        result.assets[relative] = assetDataUrl(installed.directory, relative);
      });
    }
    return result;
  }
  function list() {
    ensureStorage();
    const registry = readRegistry();
    return fs.readdirSync(installedRoot, { withFileTypes: true })
      .filter(function (entry) { return entry.isDirectory() && PLUGIN_ID_PATTERN.test(entry.name); })
      .map(function (entry) { return entry.name; })
      .sort()
      .map(function (id) {
        try { return summary(id, registry); }
        catch (error) {
          return {
            id: id, name: id, version: '', description: '', author: '', homepage: '', apiVersion: 1,
            main: '', style: '', icon: '', capabilities: [], settingsSchema: [], enabled: false,
            settings: {}, installedAt: null, updatedAt: null, code: '', css: '', assets: {}, iconDataUrl: '',
            error: error && error.message ? error.message : 'Плагин повреждён.'
          };
        }
      });
  }
  function installArchive(buffer, archiveName) {
    const lowerName = String(archiveName || '').toLowerCase();
    if (lowerName && !lowerName.endsWith('.zip') && !lowerName.endsWith('.yvplugin')) fail('Нужен архив ZIP или YVPLUGIN.');
    const files = findPluginFiles(parseZip(buffer));
    let rawManifest;
    try { rawManifest = JSON.parse(files.get('plugin.json').toString('utf8')); }
    catch (error) { fail('plugin.json повреждён.'); }
    const manifest = validateManifest(rawManifest, new Set(files.keys()));
    ensureStorage();
    const registry = readRegistry();
    const previous = isPlainObject(registry.plugins[manifest.id]) ? registry.plugins[manifest.id] : null;
    const target = pluginDir(manifest.id);
    const suffix = crypto.randomBytes(6).toString('hex');
    const temporary = path.join(installedRoot, '.tmp-' + manifest.id + '-' + suffix);
    const backup = path.join(installedRoot, '.backup-' + manifest.id + '-' + suffix);
    fs.mkdirSync(temporary, { recursive: true });
    try {
      files.forEach(function (content, relative) {
        const destination = path.resolve(temporary, relative);
        if (destination !== temporary && destination.indexOf(temporary + path.sep) !== 0) fail('Путь файла в архиве указан неправильно.');
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, content);
      });
      if (fs.existsSync(target)) fs.renameSync(target, backup);
      try { fs.renameSync(temporary, target); }
      catch (error) {
        if (fs.existsSync(backup) && !fs.existsSync(target)) fs.renameSync(backup, target);
        throw error;
      }
      if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true, force: true });
    } catch (error) {
      if (fs.existsSync(temporary)) fs.rmSync(temporary, { recursive: true, force: true });
      if (fs.existsSync(backup) && !fs.existsSync(target)) fs.renameSync(backup, target);
      throw error;
    }
    const now = new Date().toISOString();
    registry.plugins[manifest.id] = {
      enabled: previous ? previous.enabled !== false : true,
      settings: mergeSettings(manifest.settingsSchema, previous && previous.settings),
      installedAt: previous && previous.installedAt ? previous.installedAt : now,
      updatedAt: now
    };
    writeRegistry(registry);
    return summary(manifest.id, registry);
  }
  function setEnabled(id, enabled) {
    ensureStorage();
    if (!fs.existsSync(pluginDir(id))) fail('Плагин не найден.');
    const registry = readRegistry();
    const previous = isPlainObject(registry.plugins[id]) ? registry.plugins[id] : {};
    registry.plugins[id] = Object.assign({}, previous, { enabled: Boolean(enabled), updatedAt: new Date().toISOString() });
    writeRegistry(registry);
    return summary(id, registry);
  }
  function remove(id) {
    ensureStorage();
    const directory = pluginDir(id);
    if (fs.existsSync(directory)) fs.rmSync(directory, { recursive: true, force: true });
    const registry = readRegistry();
    delete registry.plugins[id];
    writeRegistry(registry);
    return { id: id, removed: true };
  }
  function saveSettings(id, settings) {
    ensureStorage();
    const installed = readManifest(id);
    const registry = readRegistry();
    const previous = isPlainObject(registry.plugins[id]) ? registry.plugins[id] : {};
    registry.plugins[id] = Object.assign({}, previous, {
      settings: mergeSettings(installed.manifest.settingsSchema, settings),
      updatedAt: new Date().toISOString()
    });
    writeRegistry(registry);
    return summary(id, registry);
  }
  function rootPath() {
    ensureStorage();
    return activeRoot;
  }
  return { list: list, installArchive: installArchive, setEnabled: setEnabled, remove: remove, saveSettings: saveSettings, rootPath: rootPath };
}
function registerPluginHandlers(options) {
  const userData = options.app.getPath('userData');
  let appData = '';
  let home = '';
  let temp = '';
  try { appData = options.app.getPath('appData'); } catch (error) {}
  try { home = options.app.getPath('home'); } catch (error) {}
  try { temp = options.app.getPath('temp'); } catch (error) {}
  const fallbackRoots = [];
  if (process.platform === 'win32' && appData) fallbackRoots.push(path.join(path.dirname(appData), 'Local', 'YandexVibe', 'plugins'));
  if (home) fallbackRoots.push(path.join(home, '.yandexvibe', 'plugins'));
  if (temp) fallbackRoots.push(path.join(temp, 'YandexVibe', 'plugins'));
  fallbackRoots.push(path.join(__dirname, '.yv-cache', 'plugins'));
  fallbackRoots.push(path.join(process.cwd(), '.yv-cache', 'plugins'));
  const service = createPluginService(path.join(userData, 'plugins'), fallbackRoots);
  options.ipcMain.handle('ym:plugins:list', async function () { return service.list(); });
  options.ipcMain.handle('ym:plugins:install', async function (event, payload) {
    const data = payload && typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
    if (!data || data.length > Math.ceil(MAX_ARCHIVE_BYTES * 4 / 3) + 8) fail('Архив плагина пустой или слишком большой.');
    return service.installArchive(Buffer.from(data, 'base64'), payload && payload.name);
  });
  options.ipcMain.handle('ym:plugins:set-enabled', async function (event, payload) {
    return service.setEnabled(payload && payload.id, payload && payload.enabled);
  });
  options.ipcMain.handle('ym:plugins:remove', async function (event, payload) {
    return service.remove(payload && payload.id);
  });
  options.ipcMain.handle('ym:plugins:save-settings', async function (event, payload) {
    return service.saveSettings(payload && payload.id, payload && payload.settings);
  });
  options.ipcMain.handle('ym:plugins:open-folder', async function () {
    const folder = service.rootPath();
    if (options.shell && options.shell.openPath) {
      const error = await options.shell.openPath(folder);
      if (error) fail(error);
    }
    return folder;
  });
  return service;
}

module.exports = {
  createPluginService: createPluginService,
  parseZip: parseZip,
  crc32: crc32,
  validateManifest: validateManifest,
  registerPluginHandlers: registerPluginHandlers
};

