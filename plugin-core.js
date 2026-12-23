const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const https = require('https');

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
// Доверенные плагины вносятся разработчиками YandexVibe. Нужны id и SHA256 точного содержимого.
const TRUSTED_PLUGINS_URL = 'https://raw.githubusercontent.com/xhasturx/YandexVibe/main/trusted-plugins.json';
const BUILTIN_TRUSTED_PLUGINS = {
  schemaVersion: 1,
  revision: 3,
  updatedAt: '2026-12-21T23:47:07.288Z',
  plugins: [
    { id: 'gif-background', name: 'Гифка на фоне', version: '1.0.2', sha256: '2b14278e84555cc56fdcf8e4d78d3f8162032f3e69ce152d864c3fefe1a634b9' },
    { id: 'gif-background', name: 'Гифка на фоне', version: '1.0.1', sha256: 'd75367ec062763a1d542ab156400af4057c85d05c6bb913d7478498ef089d805' },
    { id: 'gif-background', name: 'Гифка на фоне', version: '1.0.0', sha256: '1c476a7d8fa943a4262a7cc2c8d2d12170cd9a8d2e2f55131194996907038b00' },
    { id: 'flies-and-cockroaches', name: 'Мухи и тараканы', version: '1.0.2', sha256: 'e065bf6e75797a931654e621aa302f72bf95308f868b2c11eb81ead6c934125b' },
    { id: 'flies-and-cockroaches', name: 'Мухи и тараканы', version: '1.0.1', sha256: 'c861e4c23f604ab6e9d99977ec373133d71f9de4c8ed9b1bdfbd10efbf5304fc' },
    { id: 'hello-vibe', name: 'Привет, Вайбик', version: '1.0.1', sha256: '976cf581151ec3ea5271176666a348d4e187392ff6f45ce9453be68653538fd6' }
  ],
  revoked: []
};
const TRUSTED_PLUGINS = BUILTIN_TRUSTED_PLUGINS.plugins;
function sanitizeTrustedEntries(value) {
  if (!Array.isArray(value) || value.length > 1000) fail('Некорректный список доверенных плагинов.');
  const result = [];
  const seen = new Set();
  value.forEach(function (entry) {
    if (!isPlainObject(entry)) fail('Некорректный список доверенных плагинов.');
    const id = cleanText(entry.id, 64, '').toLowerCase();
    const sha256 = String(entry.sha256 || '').toLowerCase();
    if (!PLUGIN_ID_PATTERN.test(id) || !/^[a-f0-9]{64}$/.test(sha256)) fail('Некорректный список доверенных плагинов.');
    const key = id + '|' + sha256;
    if (seen.has(key)) return;
    seen.add(key);
    result.push({ id: id, sha256: sha256, name: cleanText(entry.name, 100, ''), version: cleanText(entry.version, 40, '') });
  });
  return result;
}
function validateTrustedPluginList(raw) {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1) fail('Некорректный список доверенных плагинов.');
  const revision = Number(raw.revision);
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 1000000000) fail('Некорректная ревизия доверенных плагинов.');
  return {
    schemaVersion: 1,
    revision: revision,
    updatedAt: cleanText(raw.updatedAt, 40, ''),
    plugins: sanitizeTrustedEntries(raw.plugins),
    revoked: sanitizeTrustedEntries(raw.revoked || [])
  };
}
function normalizeTrustedState(value) {
  if (Array.isArray(value)) return { schemaVersion: 1, revision: 0, updatedAt: '', plugins: sanitizeTrustedEntries(value), revoked: [] };
  if (isPlainObject(value) && Number(value.revision) === 0) return { schemaVersion: 1, revision: 0, updatedAt: cleanText(value.updatedAt, 40, ''), plugins: sanitizeTrustedEntries(value.plugins), revoked: sanitizeTrustedEntries(value.revoked || []) };
  return validateTrustedPluginList(value);
}
function fetchTrustedPluginsText() {
  return new Promise(function (resolve, reject) {
    const request = https.get(TRUSTED_PLUGINS_URL, { headers: { Accept: 'application/json', 'User-Agent': 'YandexVibe trusted plugins' } }, function (response) {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('GitHub вернул ошибку ' + response.statusCode + ' при обновлении доверенных плагинов.'));
        return;
      }
      const chunks = [];
      let total = 0;
      response.on('data', function (chunk) {
        total += chunk.length;
        if (total > 512 * 1024) { request.destroy(new Error('Список доверенных плагинов слишком большой.')); return; }
        chunks.push(chunk);
      });
      response.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
      response.on('error', reject);
    });
    request.setTimeout(5000, function () { request.destroy(new Error('Обновление доверенных плагинов заняло слишком много времени.')); });
    request.on('error', reject);
  });
}
const PLUGIN_EXECUTABLE_EXTENSIONS = new Set(['.exe', '.dll', '.bat', '.cmd', '.ps1', '.vbs', '.scr', '.msi', '.jar', '.node', '.com', '.pif']);
function pluginContentHash(entries) {
  const hash = crypto.createHash('sha256');
  entries.forEach(function (entry) {
    hash.update(entry[0]);
    hash.update(String.fromCharCode(0));
    hash.update(String(entry[1].length));
    hash.update(String.fromCharCode(0));
    hash.update(entry[1]);
  });
  return hash.digest('hex');
}
function analyzePluginSecurity(files, manifest) {
  let entries = [];
  if (files instanceof Map) entries = Array.from(files.entries());
  else if (Array.isArray(files)) entries = files.slice();
  else if (isPlainObject(files)) entries = Object.entries(files);
  entries = entries.map(function (entry) {
    return [String(entry[0]), Buffer.isBuffer(entry[1]) ? entry[1] : Buffer.from(String(entry[1] || ''), 'utf8')];
  }).sort(function (a, b) { return a[0].localeCompare(b[0]); });
  const findings = [];
  const seen = new Set();
  function add(severity, code, title, detail, file, text, index) {
    const key = code + '|' + file;
    if (seen.has(key)) return;
    seen.add(key);
    let line = null;
    if (typeof text === 'string' && Number.isInteger(index) && index >= 0) line = text.slice(0, index).split('\n').length;
    findings.push({ severity: severity, code: code, title: title, detail: detail, file: file || '', line: line });
  }
  entries.forEach(function (entry) {
    const file = entry[0];
    const ext = path.posix.extname(file).toLowerCase();
    if (PLUGIN_EXECUTABLE_EXTENSIONS.has(ext)) {
      add('critical', 'executable-file', 'Исполняемый файл внутри плагина', 'Плагин содержит файл, который может запускать отдельный код вне интерфейса YandexVibe.', file, '', -1);
      return;
    }
    if (['.js', '.css', '.html', '.htm', '.svg'].indexOf(ext) === -1) return;
    const rawText = entry[1].toString('utf8').slice(0, 4 * 1024 * 1024);
    const text = rawText.replace(/\\u([0-9a-f]{4})/gi, function (match, code) { return String.fromCharCode(parseInt(code, 16)); }).replace(/\\x([0-9a-f]{2})/gi, function (match, code) { return String.fromCharCode(parseInt(code, 16)); }).replace(/['"`]\s*\+\s*['"`]/g, '');
    function find(pattern) { const match = pattern.exec(text); return match ? match.index : -1; }
    const urls = (text.match(/https?:\/\/[^\s'" )<]+/gi) || []).filter(function (url) {
      return !/^https?:\/\/(localhost|127\.0\.0\.1|www\.w3\.org)([:\/]|$)/i.test(url);
    });
    const auth = find(/loadAuth|saveAuth|clearAuth|desktopAPI|ym:auth|ym:request|oauth|authorization|access[_-]?token|refresh[_-]?token|session[_-]?token|document\.cookie|yandex[^\n]{0,40}(token|auth|account)|token[^\n]{0,40}yandex/i);
    const password = find(/password|passwd|парол/i);
    const storage = find(/localStorage|sessionStorage|indexedDB|document\.cookie/i);
    const network = find(/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|sendBeacon|axios\s*\(|\$\.ajax|new\s+Image\s*\(/i);
    const dynamic = find(/\beval\s*\(|new\s+Function\s*\(|setTimeout\s*\(\s*['"]|setInterval\s*\(\s*['"]|Worker\s*\(|SharedWorker\s*\(|importScripts\s*\(|\bimport\s*\(|createElement\s*\(\s*['"]script['"]/i);
    const nodeAccess = find(/\brequire\s*\(|\bprocess\s*\.|child_process|ipcRenderer|\belectron\b|__dirname|__filename|\bfs\s*\./i);
    const destructive = find(/rmSync|rmdirSync|unlinkSync|Remove-Item|powershell|cmd\.exe|shutdown(?:\.exe)?|reg\s+add/i);
    const keyboard = find(/addEventListener\s*\(\s*['"](?:keydown|keyup|keypress)['"]/i);
    const clipboard = find(/navigator\.clipboard\.readText|clipboard\.read\s*\(/i);
    const miner = find(/coinhive|cryptonight|crypto[- ]?miner|startMining/i);
    const decode = find(/\batob\s*\(|String\.fromCharCode|unescape\s*\(/i);
    const hexCount = text.split(String.fromCharCode(92) + 'x').length - 1;
    const obfuscated = hexCount >= 12 || /[A-Za-z0-9+/]{180,}={0,2}/.test(text) || /_0x[0-9a-f]{4,}/i.test(text);
    if ((auth >= 0 || password >= 0) && network >= 0) add('critical', 'account-stealer', 'Похоже на стиллер аккаунта или токена', 'Код обращается к данным авторизации и одновременно работает с сетью. Так может выглядеть кража аккаунта Яндекса, токена или пароля.', file, text, network);
    else if (storage >= 0 && network >= 0) add('critical', 'data-exfiltration', 'Похоже на отправку локальных данных наружу', 'Код читает локальное хранилище или cookie и одновременно работает с сетью.', file, text, network);
    else if (auth >= 0) add('high', 'account-token-access', 'Доступ к аккаунту или токену', 'Код обращается к авторизации, токену, cookie или аккаунту Яндекса.', file, text, auth);
    else if (password >= 0) add('medium', 'password-reference', 'Работа с паролем', 'В коде есть обращение к паролю или полю ввода пароля.', file, text, password);
    if (network >= 0 && urls.length) add('high', 'external-network', 'Соединение с внешним сервером', 'Плагин обращается к внешнему адресу ' + urls[0].slice(0, 120) + '.', file, text, network);
    else if (network >= 0) add('medium', 'network-access', 'Сетевые запросы', 'Плагин может отправлять и получать данные по сети.', file, text, network);
    else if (urls.length && ext === '.css') add('medium', 'remote-resource', 'Внешний ресурс в стилях', 'Стили загружают внешний ресурс с адреса ' + urls[0].slice(0, 120) + '.', file, text, text.indexOf(urls[0]));
    else if (urls.length) add('low', 'external-link', 'Внешняя ссылка', 'В коде есть внешний адрес ' + urls[0].slice(0, 120) + '.', file, text, text.indexOf(urls[0]));
    if (dynamic >= 0 && (network >= 0 || decode >= 0)) add('critical', 'dynamic-remote-code', 'Загрузка или распаковка чужого кода', 'Плагин может выполнять код, полученный по сети или спрятанный в закодированном виде.', file, text, dynamic);
    else if (dynamic >= 0) add('high', 'dynamic-code', 'Выполнение динамического кода', 'Плагин использует eval, Function, динамический импорт или похожую возможность.', file, text, dynamic);
    if (destructive >= 0) add('critical', 'destructive-actions', 'Опасные действия с системой', 'В коде есть признаки удаления файлов, запуска командной оболочки или выключения компьютера.', file, text, destructive);
    else if (nodeAccess >= 0) add('high', 'node-electron-access', 'Доступ к Node.js или Electron', 'Плагин пытается получить возможности, которые не нужны обычному плагину интерфейса.', file, text, nodeAccess);
    if (keyboard >= 0 && network >= 0) add('critical', 'keylogger', 'Похоже на кейлоггер', 'Плагин слушает нажатия клавиш и одновременно работает с сетью.', file, text, keyboard);
    else if (keyboard >= 0) add('medium', 'keyboard-tracking', 'Отслеживание клавиш', 'Плагин слушает нажатия клавиш. Это может быть горячая клавиша, а может быть сбор вводимого текста.', file, text, keyboard);
    if (clipboard >= 0 && network >= 0) add('critical', 'clipboard-stealer', 'Похоже на кражу буфера обмена', 'Плагин читает буфер обмена и одновременно работает с сетью.', file, text, clipboard);
    else if (clipboard >= 0) add('high', 'clipboard-access', 'Чтение буфера обмена', 'Плагин может читать текст, который пользователь скопировал.', file, text, clipboard);
    if (miner >= 0) add('critical', 'crypto-miner', 'Похоже на криптомайнер', 'В коде есть признаки майнинга криптовалюты.', file, text, miner);
    if (obfuscated) add('medium', 'obfuscated-code', 'Запутанный или спрятанный код', 'В плагине много закодированных данных или признаков обфускации, поэтому его поведение трудно проверить.', file, text, 0);
    else if (decode >= 0) add('medium', 'encoded-data', 'Закодированные данные', 'Плагин распаковывает закодированные данные во время работы.', file, text, decode);
    if (ext === '.svg' && /<script|onload\s*=|href\s*=\s*['"]https?:/i.test(text)) add('high', 'active-svg', 'Активный SVG-файл', 'SVG содержит скрипт, обработчик загрузки или внешнюю ссылку.', file, text, 0);
    if (ext === '.css' && /expression\s*\(|javascript\s*:/i.test(text)) add('high', 'active-css', 'Активный CSS', 'Стили содержат исполняемые конструкции.', file, text, 0);
  });
  const weights = { critical: 45, high: 25, medium: 12, low: 5 };
  const score = Math.min(100, findings.reduce(function (sum, finding) { return sum + (weights[finding.severity] || 0); }, 0));
  const dangerous = findings.some(function (finding) { return finding.severity === 'critical'; }) || score >= 60;
  const suspicious = !dangerous && (score >= 20 || findings.some(function (finding) { return finding.severity === 'high'; }));
  findings.sort(function (a, b) { return (weights[b.severity] - weights[a.severity]) || a.file.localeCompare(b.file); });
  return {
    hash: pluginContentHash(entries),
    score: score,
    risk: dangerous ? 'dangerous' : suspicious ? 'suspicious' : 'safe',
    dangerous: dangerous,
    suspicious: suspicious,
    findings: findings,
    summary: dangerous ? 'Статический анализ нашёл опасные признаки.' : suspicious ? 'Статический анализ нашёл подозрительные признаки.' : 'Статический анализ не нашёл явных опасных признаков.'
  };
}
function isTrustedPlugin(id, hash, trustedPlugins) {
  const state = trustedPlugins === undefined ? BUILTIN_TRUSTED_PLUGINS : normalizeTrustedState(trustedPlugins);
  const normalizedHash = String(hash || '').toLowerCase();
  if (state.revoked.some(function (entry) { return entry.id === id && entry.sha256 === normalizedHash; })) return false;
  return state.plugins.some(function (entry) { return entry.id === id && entry.sha256 === normalizedHash; });
}
function createPluginService(root, fallbackRoots, options) {
  let activeRoot = root;
  let installedRoot = path.join(activeRoot, 'installed');
  let registryPath = path.join(activeRoot, 'registry.json');
  let storageReady = false;
  let trustedState = options && options.trustedPlugins ? normalizeTrustedState(options.trustedPlugins) : validateTrustedPluginList(BUILTIN_TRUSTED_PLUGINS);
  let trustedSource = options && options.trustedPlugins ? 'custom' : 'built-in';
  let trustedCacheLoaded = false;
  let lastTrustedRefreshAttempt = 0;
  let trustedRefreshPromise = null;
  let lastTrustedRefreshError = '';
  function trustedCachePath() { return path.join(activeRoot, 'trusted-plugins-cache.json'); }
  function loadCachedTrustedPlugins() {
    if (trustedCacheLoaded || (options && options.trustedPlugins)) return;
    trustedCacheLoaded = true;
    try {
      ensureStorage();
      const cached = validateTrustedPluginList(readJsonFile(trustedCachePath()));
      if (cached.revision >= trustedState.revision) { trustedState = cached; trustedSource = 'cache'; }
    } catch (error) {}
  }
  function getTrustedPluginsStatus() {
    loadCachedTrustedPlugins();
    return { revision: trustedState.revision, source: trustedSource, count: trustedState.plugins.length, revokedCount: trustedState.revoked.length, updatedAt: trustedState.updatedAt, lastRefreshError: lastTrustedRefreshError, url: TRUSTED_PLUGINS_URL };
  }
  async function refreshTrustedPlugins(force) {
    loadCachedTrustedPlugins();
    if ((options && options.trustedPlugins) || (options && options.disableTrustedRefresh)) return getTrustedPluginsStatus();
    const now = Date.now();
    if (!force && now - lastTrustedRefreshAttempt < 60000) return getTrustedPluginsStatus();
    if (trustedRefreshPromise) return trustedRefreshPromise;
    lastTrustedRefreshAttempt = now;
    trustedRefreshPromise = (async function () {
      try {
        const body = options && options.trustedPluginsFetcher ? await options.trustedPluginsFetcher(TRUSTED_PLUGINS_URL) : await fetchTrustedPluginsText();
        const next = validateTrustedPluginList(typeof body === 'string' ? JSON.parse(body) : body);
        if (next.revision < trustedState.revision) throw new Error('GitHub вернул старую ревизию доверенных плагинов.');
        trustedState = next;
        trustedSource = 'remote';
        lastTrustedRefreshError = '';
        ensureStorage();
        writeJsonAtomic(trustedCachePath(), next);
      } catch (error) {
        lastTrustedRefreshError = error && error.message ? error.message : 'Не удалось обновить доверенные плагины.';
      } finally {
        trustedRefreshPromise = null;
      }
      return getTrustedPluginsStatus();
    })();
    return trustedRefreshPromise;
  }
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
    if (!isPlainObject(parsed)) return { plugins: {}, securityCheckDisabled: false };
    return {
      plugins: isPlainObject(parsed.plugins) ? parsed.plugins : {},
      securityCheckDisabled: parsed.securityCheckDisabled === true
    };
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
    loadCachedTrustedPlugins();
    const installed = readManifest(id);
    const manifest = installed.manifest;
    const state = isPlainObject(registry.plugins[id]) ? registry.plugins[id] : {};
    const installedFiles = new Map();
    installed.fileNames.forEach(function (relative) {
      installedFiles.set(relative, fs.readFileSync(path.join(installed.directory, relative)));
    });
    const analysis = analyzePluginSecurity(installedFiles, manifest);
    const trusted = isTrustedPlugin(manifest.id, analysis.hash, trustedState);
    const checkDisabled = registry.securityCheckDisabled === true;
    const blocked = !checkDisabled && !trusted;
    const requestedEnabled = state.enabled !== false;
    const enabled = requestedEnabled && !blocked;
    const blockReasons = [];
    if (blocked) {
      blockReasons.push('Плагин не входит в список доверенных плагинов YandexVibe.');
      if (analysis.dangerous) blockReasons.push('Статический анализ нашёл опасные признаки в коде плагина.');
      else if (analysis.suspicious) blockReasons.push('Статический анализ нашёл подозрительные признаки в коде плагина.');
      else blockReasons.push('Статический анализ не нашёл явных опасных признаков, но недоверенный плагин всё равно не включается при включённой проверке.');
    }
    const result = Object.assign({}, manifest, {
      enabled: enabled,
      requestedEnabled: requestedEnabled,
      blocked: blocked,
      security: Object.assign({}, analysis, {
        trusted: trusted,
        checkEnabled: !checkDisabled,
        blocked: blocked,
        blockReasons: blockReasons
      }),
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
            settings: {}, installedAt: null, updatedAt: null, code: '', css: '', assets: {}, iconDataUrl: '', requestedEnabled: false, blocked: true, security: null,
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
    const analysis = analyzePluginSecurity(files, manifest);
    const trusted = isTrustedPlugin(manifest.id, analysis.hash, trustedState);
    const blocked = registry.securityCheckDisabled !== true && !trusted;
    const now = new Date().toISOString();
    registry.plugins[manifest.id] = {
      enabled: blocked ? false : previous ? previous.enabled !== false : true,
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
    if (enabled) {
      const current = summary(id, registry);
      if (current.blocked) fail('Плагин заблокирован проверкой безопасности. ' + current.security.blockReasons.join(' '));
    }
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
  function getSecuritySettings() {
    ensureStorage();
    const registry = readRegistry();
    const disabled = registry.securityCheckDisabled === true;
    return { checkEnabled: !disabled, disableCheck: disabled, trusted: getTrustedPluginsStatus() };
  }
  function setSecurityCheckDisabled(disabled) {
    ensureStorage();
    const registry = readRegistry();
    registry.securityCheckDisabled = Boolean(disabled);
    writeRegistry(registry);
    return getSecuritySettings();
  }
  function rootPath() {
    ensureStorage();
    return activeRoot;
  }
  return { list: list, installArchive: installArchive, setEnabled: setEnabled, remove: remove, saveSettings: saveSettings, getSecuritySettings: getSecuritySettings, setSecurityCheckDisabled: setSecurityCheckDisabled, refreshTrustedPlugins: refreshTrustedPlugins, getTrustedPluginsStatus: getTrustedPluginsStatus, rootPath: rootPath };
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
  options.ipcMain.handle('ym:plugins:list', async function () { await service.refreshTrustedPlugins(false); return service.list(); });
  options.ipcMain.handle('ym:plugins:security:get', async function () { await service.refreshTrustedPlugins(false); return service.getSecuritySettings(); });
  options.ipcMain.handle('ym:plugins:security:set-disabled', async function (event, payload) { return service.setSecurityCheckDisabled(Boolean(payload && payload.disabled)); });
  options.ipcMain.handle('ym:plugins:install', async function (event, payload) {
    await service.refreshTrustedPlugins(false);
    const data = payload && typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
    if (!data || data.length > Math.ceil(MAX_ARCHIVE_BYTES * 4 / 3) + 8) fail('Архив плагина пустой или слишком большой.');
    return service.installArchive(Buffer.from(data, 'base64'), payload && payload.name);
  });
  options.ipcMain.handle('ym:plugins:set-enabled', async function (event, payload) {
    await service.refreshTrustedPlugins(false);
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
  service.refreshTrustedPlugins(true).catch(function () {});
  const trustedTimer = setInterval(function () { service.refreshTrustedPlugins(true).catch(function () {}); }, 6 * 60 * 60 * 1000);
  if (trustedTimer.unref) trustedTimer.unref();
  return service;
}

module.exports = {
  createPluginService: createPluginService,
  parseZip: parseZip,
  crc32: crc32,
  validateManifest: validateManifest,
  analyzePluginSecurity: analyzePluginSecurity,
  isTrustedPlugin: isTrustedPlugin,
  TRUSTED_PLUGINS: TRUSTED_PLUGINS,
  BUILTIN_TRUSTED_PLUGINS: BUILTIN_TRUSTED_PLUGINS,
  TRUSTED_PLUGINS_URL: TRUSTED_PLUGINS_URL,
  validateTrustedPluginList: validateTrustedPluginList,
  registerPluginHandlers: registerPluginHandlers
};

