const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { hashFile } = require('../src/managed-engine.cjs');
const { verifyPackedApp } = require('./verify-packed.cjs');
const manifest = require('../orbit-chromium-manifest.json');
const pkg = require('../package.json');

const root = path.resolve(__dirname, '..');
const archiveName = manifest.id + '-win-x64.zip';

async function checkEngine(file) {
  let checksum;
  try {
    checksum = await hashFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`Архив Chromium не найден: ${file}. Укажите путь к ${archiveName} через --engine.`);
  }
  if (checksum !== manifest.archiveSha256) {
    throw new Error(`SHA-256 архива Chromium не совпадает с orbit-chromium-manifest.json: ${file}`);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    engine: { type: 'string' },
    'output-dir': { type: 'string' },
  } });
  const archive = path.resolve(values.engine ?? path.join(root, 'dist', archiveName));
  await checkEngine(archive);
  let output;
  if (values['output-dir']) {
    output = path.resolve(values['output-dir']);
  } else {
    const builds = path.join(root, 'dist', 'installers');
    await fs.mkdir(builds, { recursive: true });
    output = await fs.mkdtemp(path.join(builds, `MEOW-${pkg.version}-`));
  }
  console.log('Каталог установщика:', output);

  const { Arch, Platform, build } = require('electron-builder');
  await build({
    projectDir: root,
    targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
    publish: 'never',
    config: {
      ...pkg.build,
      directories: { ...pkg.build.directories, output },
      compression: 'normal',
      extraResources: [{ from: archive, to: 'engines/' + archiveName }],
      afterPack: async context => {
        verifyPackedApp(context.appOutDir, pkg.version);
        await checkEngine(path.join(context.appOutDir, 'resources', 'engines', archiveName));
      },
      nsis: {
        artifactName: 'MEOW-Browser-Setup-${version}.exe',
        oneClick: true,
        perMachine: false,
        allowElevation: false,
        packElevateHelper: false,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        runAfterFinish: true,
        deleteAppDataOnUninstall: false,
        differentialPackage: false,
      },
    },
  });
  console.log('Установщик:', path.join(output, `MEOW-Browser-Setup-${pkg.version}.exe`));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
