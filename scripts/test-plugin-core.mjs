import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const pluginCore = createRequire(import.meta.url)('../plugin-core.js');

function makeZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  files.forEach(function (file) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.data, 'utf8');
    const crc = pluginCore.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  });
  const centralSize = centralParts.reduce(function (sum, part) { return sum + part.length; }, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat(localParts.concat(centralParts, [end]));
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yandexvibe-plugin-test-'));
try {
  const manifest = {
    id: 'test-plugin',
    name: 'Тестовый плагин',
    version: '1.0.0',
    main: 'index.js',
    style: 'style.css',
    icon: 'assets/icon.svg',
    settings: [
      { key: 'enabledFeature', label: 'Функция', type: 'boolean', default: true },
      { key: 'accent', label: 'Цвет', type: 'color', default: '#ffcc00' }
    ]
  };
  const archive = makeZip([
    { name: 'test-plugin/plugin.json', data: JSON.stringify(manifest) },
    { name: 'test-plugin/index.js', data: 'module.exports = { activate: function () {} };' },
    { name: 'test-plugin/style.css', data: 'body { --test-plugin: 1; }' },
    { name: 'test-plugin/assets/icon.svg', data: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }
  ]);
  const service = pluginCore.createPluginService(root);
  const installed = service.installArchive(archive, 'test-plugin.zip');
  assert.strictEqual(installed.id, 'test-plugin');
  assert.strictEqual(installed.settings.accent, '#ffcc00');
  assert.ok(installed.code.indexOf('activate') !== -1);
  assert.ok(installed.css.indexOf('--test-plugin') !== -1);
  assert.ok(installed.iconDataUrl.indexOf('data:image/svg+xml;base64,') === 0);
  const saved = service.saveSettings('test-plugin', { enabledFeature: false, accent: '#112233' });
  assert.strictEqual(saved.settings.enabledFeature, false);
  assert.strictEqual(saved.settings.accent, '#112233');
  const disabled = service.setEnabled('test-plugin', false);
  assert.strictEqual(disabled.enabled, false);
  assert.strictEqual(disabled.code, '');
  assert.strictEqual(service.list().length, 1);
  service.remove('test-plugin');
  assert.strictEqual(service.list().length, 0);
  const blockedRoot = path.join(root, 'blocked-root');
  fs.writeFileSync(blockedRoot, 'blocked');
  const fallbackRoot = path.join(root, 'fallback-plugins');
  const fallbackService = pluginCore.createPluginService(blockedRoot, [fallbackRoot]);
  const fallbackInstalled = fallbackService.installArchive(archive, 'test-plugin.zip');
  assert.strictEqual(fallbackInstalled.id, 'test-plugin');
  assert.strictEqual(fallbackService.rootPath(), fallbackRoot);
  assert.strictEqual(fallbackService.list().length, 1);
  assert.throws(function () {
    pluginCore.parseZip(makeZip([{ name: '../evil.txt', data: 'x' }]));
  }, /Путь файла в архиве/);
  console.log('plugin-core tests passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

