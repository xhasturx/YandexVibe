import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

let bump = 'patch';
let version = '';
let notesFile = '.release-notes.md';
let dryRun = false;
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--dry-run') dryRun = true;
  else if (arg === '--bump') bump = process.argv[++i];
  else if (arg === '--version') version = process.argv[++i];
  else if (arg === '--notes') notesFile = process.argv[++i];
  else throw new Error('Неизвестный аргумент ' + arg);
}

function run(command, options) {
  execSync(command, Object.assign({ stdio: 'inherit' }, options || {}));
}
function capture(command) {
  return execSync(command, { encoding: 'utf8' }).trim();
}

const packagePath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
const parts = String(pkg.version).split('.').map(Number);
let next = version;
if (!next) {
  if (bump === 'major') next = (parts[0] + 1) + '.0.0';
  else if (bump === 'minor') next = parts[0] + '.' + (parts[1] + 1) + '.0';
  else if (bump === 'patch') next = parts[0] + '.' + parts[1] + '.' + (parts[2] + 1);
  else throw new Error('Bump должен быть patch, minor или major');
}
if (!/^\d+\.\d+\.\d+$/.test(next)) throw new Error('Версия должна выглядеть как 1.0.1');
const tag = 'v' + next;
if (capture('git tag --list ' + tag)) throw new Error('Тег уже существует ' + tag);
if (!fs.existsSync(notesFile)) throw new Error('Не найден файл с описанием изменений ' + notesFile);
const notes = fs.readFileSync(notesFile, 'utf8').trim();
if (!notes) throw new Error('Файл с описанием изменений пустой');

run('npm run check');
const secretPattern = /ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY|y0__[A-Za-z0-9_-]{20,}/;
for (const file of ['app.js', 'main.js', 'app-main.js', 'plugin-core.js', 'update-core.js', 'preload.js', 'index.html', 'README.md', 'package.json', 'asr_align.py']) {
  if (secretPattern.test(fs.readFileSync(file, 'utf8'))) throw new Error('Проверка нашла похожие на секреты строки в ' + file);
}

if (dryRun) {
  console.log('Проверка пройдена. Следующая версия ' + next);
  console.log('Публикация не выполнялась.');
  process.exit(0);
}

const branch = capture('git branch --show-current');
if (branch !== 'main') throw new Error('Релиз публикуется из ветки main. Сейчас открыта ветка ' + branch);

pkg.version = next;
fs.writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

let readme = fs.readFileSync('README.md', 'utf8');
readme = readme.replace(/version-\d+\.\d+\.\d+/, 'version-' + next);
fs.writeFileSync('README.md', readme, 'utf8');

const date = new Date().toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
const entry = '## ' + next + ' — ' + date + '\n\n' + notes + '\n\n';
let changelog = fs.readFileSync('CHANGELOG.md', 'utf8').replace(/\r\n/g, '\n');
const insertAt = changelog.indexOf('\n\n');
changelog = insertAt >= 0 ? changelog.slice(0, insertAt + 2) + entry + changelog.slice(insertAt + 2) : entry + changelog;
fs.writeFileSync('CHANGELOG.md', changelog, 'utf8');

run('npm install --package-lock-only --ignore-scripts');
run('npm run check');
const localElectronDist = path.join(root, 'node_modules', 'electron', 'dist');
if (fs.existsSync(path.join(localElectronDist, 'electron.exe'))) {
  const builderConfig = JSON.parse(JSON.stringify(pkg.build));
  builderConfig.electronDist = localElectronDist;
  builderConfig.electronVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
  builderConfig.npmRebuild = false;
  builderConfig.buildDependenciesFromSource = false;
  fs.writeFileSync('electron-builder.local.json', JSON.stringify(builderConfig, null, 2));
  run('npx electron-builder --win portable --config electron-builder.local.json', { env: Object.assign({}, process.env, { NODE_OPTIONS: '--max-old-space-size=8192', CSC_IDENTITY_AUTO_DISCOVERY: 'false' }) });
} else {
  run('npm run dist', { env: Object.assign({}, process.env, { NODE_OPTIONS: '--max-old-space-size=8192' }) });
}

const exeName = 'YandexVibe-' + next + '-windows-x64.exe';
const exePath = path.join('dist', exeName);
if (!fs.existsSync(exePath)) throw new Error('Не найдена собранная версия ' + exePath);
const hash = crypto.createHash('sha256').update(fs.readFileSync(exePath)).digest('hex');
fs.writeFileSync(path.join('dist', 'SHA256SUMS.txt'), hash + '  ' + exeName + '\n', 'utf8');
const updateFiles = pkg.build.files.filter(function (file) { return ['main.js', 'README.md', 'LICENSE'].indexOf(file) === -1; });
const electronPackage = JSON.parse(fs.readFileSync(path.join('node_modules', 'electron', 'package.json'), 'utf8'));
const updateManifest = {
  schemaVersion: 1,
  version: next,
  bootstrapVersion: pkg.dependencies && Object.keys(pkg.dependencies).length ? 2 : 1,
  electronVersion: electronPackage.version,
  bootstrapHash: crypto.createHash('sha256').update(fs.readFileSync('main.js')).update(fs.readFileSync('update-core.js')).digest('hex'),
  full: { asset: exeName, sha256: hash, size: fs.statSync(exePath).size },
  generatedAt: new Date().toISOString(),
  files: updateFiles.map(function (file) {
    const content = fs.readFileSync(file);
    const asset = 'update-' + file;
    return {
      path: file,
      asset: asset,
      sha256: crypto.createHash('sha256').update(content).digest('hex'),
      size: content.length
    };
  })
};
fs.writeFileSync('update-manifest.json', JSON.stringify(updateManifest, null, 2) + '\n', 'utf8');
const releaseNotes = [
  '# YandexVibe ' + next,
  '',
  '## Что обновилось',
  '',
  notes,
  '',
  '## Установка',
  '',
  'Скачайте ' + exeName + ' и запустите его. Установка не требуется.',
  '',
  'Сборка пока не подписана цифровым сертификатом, поэтому Windows SmartScreen может показать предупреждение о неизвестном издателе.',
  '',
  'Контрольная сумма SHA256 находится в файле SHA256SUMS.txt.',
  '',
  'SHA256 ' + hash,
  ''
].join('\n');
fs.writeFileSync(path.join('dist', 'release-notes.md'), releaseNotes, 'utf8');

run('git add .');
run('git commit -m "Release YandexVibe ' + next + '"');
run('git tag -a ' + tag + ' -m "YandexVibe ' + next + '"');
run('git push origin main');
run('git push origin ' + tag);
run('gh release create ' + tag + ' "' + exePath + '" "dist/SHA256SUMS.txt" --title "YandexVibe ' + next + '" --notes-file dist/release-notes.md');
run('gh release view ' + tag + ' --json tagName,name,url');
console.log('Релиз опубликован ' + tag);
