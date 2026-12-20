import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../update-core.js');

assert.equal(core.compareVersions('1.0.1', '1.0.0'), 1);
assert.equal(core.compareVersions('1.0.0', '1.0.0'), 0);
assert.equal(core.compareVersions('1.9.9', '2.0.0'), -1);

const files = core.UPDATE_FILES.map(function (file) {
  return { path: file, asset: 'update-' + file, sha256: 'a'.repeat(64), size: 100 };
});
const manifest = {
  schemaVersion: 1,
  version: '1.1.0',
  bootstrapVersion: 1,
  electronVersion: '35.7.5',
  files: files
};
assert.equal(core.validateManifest(manifest, { version: '1.1.0', bootstrapVersion: 1, electronMajor: '35' }), manifest);
assert.throws(function () {
  core.validateManifest(Object.assign({}, manifest, { electronVersion: '36.0.0' }), { version: '1.1.0', bootstrapVersion: 1, electronMajor: '35' });
});
assert.throws(function () {
  const bad = JSON.parse(JSON.stringify(manifest));
  bad.files[0].path = '../app-main.js';
  core.validateManifest(bad, { version: '1.1.0', bootstrapVersion: 1, electronMajor: '35' });
});
assert.equal(core.validatePointer({ version: '1.1.0', files: files, previous: null }).version, '1.1.0');
const appMain = fs.readFileSync(new URL('../app-main.js', import.meta.url), 'utf8');
const publish = fs.readFileSync(new URL('./publish-release.mjs', import.meta.url), 'utf8');
assert.ok(appMain.includes('prepareFullUpdate'));
assert.ok(appMain.includes('installFullUpdate'));
assert.ok(appMain.includes('autoUpdateOnStartup'));
assert.ok(appMain.includes('PORTABLE_EXECUTABLE_FILE'));
assert.ok(appMain.includes('fs.rmSync(updatePointerPath()'));
assert.ok(!appMain.includes('fullUpdateRequired: true'));
assert.ok(publish.includes('bootstrapHash'));
assert.ok(publish.includes('pkg.build.files.filter'));
assert.ok(appMain.includes('cancelStaleFullAsr'));
assert.ok(appMain.includes('pythonCommandCandidates().slice(0, 1)'));
assert.ok(appMain.includes('180000, owner'));
assert.ok(appMain.includes("PYTHONIOENCODING: 'utf-8'"));
console.log('update-core tests passed');
