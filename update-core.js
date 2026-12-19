const UPDATE_FILES = [
  'app-main.js', 'plugin-core.js',
  'update-core.js',
  'preload.js',
  'index.html',
  'styles.css',
  'app.js',
  'asr_align.py'
];

function isVersion(value) {
  return /^\d+\.\d+\.\d+$/.test(String(value || ''));
}

function compareVersions(left, right) {
  const a = String(left).split('.').map(Number);
  const b = String(right).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function validateFileEntries(files) {
  if (!Array.isArray(files) || files.length !== UPDATE_FILES.length) {
    throw new Error('Некорректный список файлов обновления');
  }
  const seen = new Set();
  for (const entry of files) {
    if (!entry || UPDATE_FILES.indexOf(entry.path) === -1 || seen.has(entry.path)) {
      throw new Error('Некорректный путь файла обновления');
    }
    seen.add(entry.path);
    if (entry.asset !== 'update-' + entry.path) throw new Error('Некорректное имя файла обновления');
    if (!/^[a-f0-9]{64}$/.test(String(entry.sha256 || ''))) throw new Error('Некорректный хэш файла обновления');
    if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > 8 * 1024 * 1024) {
      throw new Error('Некорректный размер файла обновления');
    }
  }
  return files;
}

function validateManifest(manifest, options) {
  const opts = options || {};
  if (!manifest || manifest.schemaVersion !== 1) throw new Error('Неподдерживаемый формат обновления');
  if (!isVersion(manifest.version)) throw new Error('Некорректная версия обновления');
  if (opts.version && manifest.version !== opts.version) throw new Error('Версия манифеста не совпадает с релизом');
  if (!Number.isSafeInteger(manifest.bootstrapVersion) || manifest.bootstrapVersion > Number(opts.bootstrapVersion || 1)) {
    throw new Error('Для этого обновления нужна полная версия приложения');
  }
  const electronMajor = String(manifest.electronVersion || '').split('.')[0];
  if (opts.electronMajor && electronMajor !== String(opts.electronMajor)) {
    throw new Error('Для этого обновления нужна полная версия приложения');
  }
  validateFileEntries(manifest.files);
  const total = manifest.files.reduce(function (sum, entry) { return sum + entry.size; }, 0);
  if (total > 24 * 1024 * 1024) throw new Error('Обновление слишком большое');
  return manifest;
}

function validatePointer(pointer) {
  if (!pointer || !isVersion(pointer.version)) throw new Error('Некорректный указатель обновления');
  validateFileEntries(pointer.files);
  if (pointer.previous) {
    if (!isVersion(pointer.previous.version)) throw new Error('Некорректная предыдущая версия');
    validateFileEntries(pointer.previous.files);
  }
  return pointer;
}

module.exports = {
  UPDATE_FILES: UPDATE_FILES,
  isVersion: isVersion,
  compareVersions: compareVersions,
  validateFileEntries: validateFileEntries,
  validateManifest: validateManifest,
  validatePointer: validatePointer
};
