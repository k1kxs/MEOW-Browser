// Builds the self-contained kit: one folder with the portable executable, the
// engine archive next to it (installed automatically on first run) and the
// launch instructions generated for the current version. The release report is
// written after the ZIP is final, next to it (it contains the ZIP hash, so it
// cannot live inside the archive).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { verifyPackedApp } = require('./verify-packed.cjs');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const releaseDirectory = path.join(ROOT, 'dist');
const signed = process.argv[2] === '--signed-build';
const customOutput = signed || process.argv[2] === '--build-dir';
if (process.argv.length !== (customOutput ? 4 : 2)) throw new Error('Usage: node scripts/build-kit.cjs [--build-dir directory | --signed-build directory]');
const DIST = customOutput ? path.resolve(process.argv[3]) : releaseDirectory;
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'orbit-chromium-manifest.json'), 'utf8'));
const version = pkg.version;

const executable = path.join(DIST, `MEOW-Browser-${version}.exe`);
const engine = path.join(releaseDirectory, `${manifest.id}-win-x64.zip`);
const launchNotes = [
  `MEOW Browser ${version} — самодостаточный комплект`,
  '',
  'Быстрый путь: запустите «MEOW Browser.exe» из этой папки.',
  'Движок устанавливается автоматически при первом запуске из папки engines.',
  'Интернет для установки движка не нужен.',
  '',
  '1. Дождитесь, пока в меню «Движки» появится «Chromium · ' + manifest.version + '».',
  '2. Создайте профиль и нажмите «Запустить».',
  '3. «Проверить отпечаток» в меню профиля покажет, что все каналы применились.',
  '',
  'Импорт настроек из общего файла (например, из облачной папки):',
  `  MEOW Browser.exe --import-settings="путь\\к\\файлу.orbit"`,
  '  или задайте переменную ORBIT_IMPORT_SETTINGS.',
  '  Неизменённый файл повторно не импортируется: копии не появляются.',
  '',
  'Обновление расширения: повторная установка того же .crx.',
  'Нет Gecko-движка: меню профиля → «Создать копию в Chromium».',
  '',
  ...(signed ? [`Контрольные суммы и сведения о подписи — в kit-integrity-${version}.json рядом с ZIP.`] : [
    'Отчёт о проверке версии лежит рядом с архивом комплекта:',
    `  Проверка-${version}.md и release-verification-${version}.json`,
  ]),
].join('\r\n') + '\r\n';


const contents = [
  `MEOW Browser ${version} — состав комплекта`,
  '',
  '  MEOW Browser.exe',
  `  engines/${path.basename(engine)}`,
  '  ЗАПУСК.txt',
  '',
  `Движок: ${manifest.id}`,
  `Версия Chromium: ${manifest.version}`,
  '',
  signed ? 'Приложение и portable EXE подписаны издателем. Сведения о подписи приведены в отчёте комплекта.' :
    'Подпись издателя отсутствует: EXE не подписан, проверяйте SHA-256 из отчёта.',
].join('\r\n') + '\r\n';

const kitName = `MEOW-${version}-kit`;
const zipName = kitName + '.zip';
const summaryName = `kit-integrity-${version}.json`;
const outputs = [kitName, zipName, summaryName];
const staging = path.join(DIST, '.building-' + kitName);
const rollbackFile = path.join(staging, 'rollback.json');
const previous = path.join(staging, 'previous');

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// If packaging was interrupted during publication, restore only the three known outputs.
// Backups stay on the same volume. A second interruption during recovery is safe.
function recover() {
  if (fs.existsSync(rollbackFile)) {
    const originals = JSON.parse(fs.readFileSync(rollbackFile, 'utf8'));
    for (const name of outputs) {
      const current = path.join(DIST, name);
      const backup = path.join(previous, name);
      if (!originals.includes(name)) {
        fs.rmSync(current, { force: true, recursive: name === kitName });
      } else if (fs.existsSync(backup)) {
        if (name === kitName) fs.rmSync(current, { force: true, recursive: true });
        fs.renameSync(backup, current);
      }
    }
    fs.unlinkSync(rollbackFile);
  }
  fs.rmSync(staging, { recursive: true, force: true });
}

function publish() {
  const originals = outputs.filter(name => fs.existsSync(path.join(DIST, name)));
  fs.mkdirSync(previous);
  for (const name of originals.filter(name => name !== kitName)) {
    fs.copyFileSync(path.join(DIST, name), path.join(previous, name), fs.constants.COPYFILE_FICLONE);
  }
  fs.writeFileSync(rollbackFile + '.tmp', JSON.stringify(originals));
  fs.renameSync(rollbackFile + '.tmp', rollbackFile);
  if (originals.includes(kitName)) fs.renameSync(path.join(DIST, kitName), path.join(previous, kitName));
  for (const name of outputs) fs.renameSync(path.join(staging, name), path.join(DIST, name));
  fs.unlinkSync(rollbackFile);
}

async function build() {
  recover();
  fs.mkdirSync(staging);
  try {
    const kit = path.join(staging, kitName);
    const zip = path.join(staging, zipName);
    const engineMember = path.join('engines', path.basename(engine));
    fs.mkdirSync(path.join(kit, 'engines'), { recursive: true });
    fs.copyFileSync(engine, path.join(kit, engineMember));
    if (await sha256(path.join(kit, engineMember)) !== manifest.archiveSha256) {
      throw new Error('Engine archive SHA-256 differs from orbit-chromium-manifest.json');
    }
    fs.copyFileSync(executable, path.join(kit, 'MEOW Browser.exe'));
    const payload = path.join(staging, 'payload');
    fs.mkdirSync(payload);
    execFileSync('tar.exe', ['-x', '-f', path.join(kit, 'MEOW Browser.exe'), '-C', payload, 'resources'], { stdio: 'inherit' });
    verifyPackedApp(payload, version);
    let signatures;
    if (signed) {
      const { publisherThumbprint, verifyPublisher } = require('../manager/publisher.cjs');
      const publisher = publisherThumbprint();
      signatures = {
        application: await verifyPublisher(path.join(DIST, 'win-unpacked', 'MEOW Browser.exe'), publisher),
        portable: await verifyPublisher(path.join(kit, 'MEOW Browser.exe'), publisher),
      };
    }
    const executableHash = await sha256(path.join(kit, 'MEOW Browser.exe'));
    fs.writeFileSync(path.join(kit, 'ЗАПУСК.txt'), launchNotes);
    fs.writeFileSync(path.join(kit, 'КОМПЛЕКТ.txt'), contents);

    // Repackaging an accepted version must preserve the exact bytes tested in Windows.
    const releasePath = path.join(DIST, `release-verification-${version}.json`);
    const released = fs.existsSync(releasePath) && JSON.parse(fs.readFileSync(releasePath, 'utf8')).files?.[zipName];
    if (released) {
      fs.copyFileSync(path.join(DIST, zipName), zip);
      if (await sha256(zip) !== released.sha256) throw new Error('Existing ZIP differs from its release report');
    } else {
      execFileSync('tar.exe', ['-a', '-c', '-f', zip, '--options', 'zip:hdrcharset=UTF-8', '-C', kit, '.'], { stdio: 'inherit' });
    }
    const scratch = path.join(staging, 'verify');
    fs.mkdirSync(scratch);
    execFileSync('tar.exe', ['-x', '-f', zip, '-C', scratch], { stdio: 'inherit' });
    const members = fs.readdirSync(scratch, { recursive: true }).filter(name => fs.statSync(path.join(scratch, name)).isFile());
    const expected = new Map([
      ['MEOW Browser.exe', executableHash], [engineMember, manifest.archiveSha256],
      ['ЗАПУСК.txt', crypto.createHash('sha256').update(launchNotes).digest('hex')],
      ['КОМПЛЕКТ.txt', crypto.createHash('sha256').update(contents).digest('hex')],
    ]);
    if (members.length !== expected.size) throw new Error('Unexpected kit contents');
    for (const member of members) {
      if (await sha256(path.join(scratch, member)) !== expected.get(member)) throw new Error('Kit verification failed: ' + member);
    }
    const zipBytes = fs.statSync(zip).size;
    const summary = {
      version, zip: path.join(DIST, zipName), zipBytes, zipSha256: await sha256(zip),
      zipMegabytes: (zipBytes / 1024 / 1024).toFixed(1), kitFolder: path.join(DIST, kitName),
      engine: manifest.id, engineSha256: manifest.archiveSha256, executableSha256: executableHash,
      members, ...(signed ? { signatures } : {}), instructionsVersion: launchNotes.split('\r\n')[0], verified: true,
    };
    fs.writeFileSync(path.join(staging, summaryName), JSON.stringify(summary, null, 2) + '\n');
    publish();
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    recover();
  }
}

async function main() {
  // Windows releases the named pipe even if the build process is killed.
  const key = crypto.createHash('sha256').update(fs.realpathSync.native(DIST).toLowerCase() + kitName).digest('hex');
  const lock = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once('error', reject);
    lock.listen('\\\\.\\pipe\\orbit-kit-' + key, resolve);
  });
  try { await build(); } finally { lock.close(); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
