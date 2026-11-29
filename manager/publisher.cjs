const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);

function publisherThumbprint() {
  const value = process.env.ORBIT_PUBLISHER_THUMBPRINT;
  if (!/^[a-f0-9]{40}$/i.test(value || '')) {
    throw new Error('Укажите отпечаток сертификата издателя в ORBIT_PUBLISHER_THUMBPRINT');
  }
  return value.toUpperCase();
}

async function verifyPublisher(executable, expectedThumbprint) {
  if (process.platform !== 'win32') throw new Error('Для проверки подписи издателя требуется Windows');
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
    '-File', path.join(__dirname, 'verify-publisher.ps1'), '-Executable', executable, '-ExpectedThumbprint', expectedThumbprint],
    { windowsHide: true, env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules') } });
  const signature = JSON.parse(stdout.trim());
  if (signature.thumbprint !== expectedThumbprint || !/^[a-f0-9]{40}$/i.test(signature.timestampSignerThumbprint)) {
    throw new Error('Ответ Windows не подтверждает подпись ожидаемого издателя');
  }
  return signature;
}

module.exports = { publisherThumbprint, verifyPublisher };
