const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { publisherThumbprint } = require('../manager/publisher.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  const pkg = require('../package.json');
  const args = process.argv.slice(2);
  const signed = args[0] === '--signed';
  if (signed && args.length !== 1) throw new Error('Usage: npm run build:signed');
  const certificate = signed ? publisherThumbprint() : null;
  if (signed && process.platform !== 'win32') throw new Error('Сборка с подписью требует Windows');
  const dist = path.join(root, 'dist');
  const acceptedReport = path.join(dist, `release-verification-${pkg.version}.json`);
  if (!signed) {
    const cliArgs = [require.resolve('electron-builder/cli.js'), '--win', 'portable', '--publish', 'never', ...args];
    let candidate;
    const customOutput = args.some(arg => /^--?(?:c|config)\.directories\.output(?:=|$)/.test(arg));
    if (!customOutput && existsSync(acceptedReport)) {
      const candidates = path.join(dist, 'candidates');
      await fs.mkdir(candidates, { recursive: true });
      candidate = await fs.mkdtemp(path.join(candidates, `Orbit-${pkg.version}-`));
      cliArgs.push('--config.directories.output=' + candidate);
      console.log('Каталог новой сборки:', candidate);
    }
    execFileSync(process.execPath, cliArgs, { cwd: root, stdio: 'inherit' });
    if (candidate) console.log(`Упаковать эту сборку: node scripts/build-kit.cjs --build-dir "${candidate}"`);
    return;
  }
  const signedRoot = path.join(dist, 'signed');
  await fs.mkdir(signedRoot, { recursive: true });
  const output = await fs.mkdtemp(path.join(signedRoot, `Orbit-${pkg.version}-`));
  console.log('Каталог сборки:', output);
  const { build, Platform, Arch } = require('electron-builder');
  await build({
    projectDir: root,
    targets: Platform.WINDOWS.createTarget(['portable'], Arch.x64),
    publish: 'never',
    config: {
      ...pkg.build,
      directories: { ...pkg.build.directories, output },
      forceCodeSigning: true,
      win: { ...pkg.build.win, signExecutable: true,
        signtoolOptions: { certificateSha1: certificate, signingHashAlgorithms: ['sha256'] } },
    },
  });
  execFileSync(process.execPath, [path.join(__dirname, 'build-kit.cjs'), '--signed-build', output],
    { cwd: root, stdio: 'inherit' });
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
