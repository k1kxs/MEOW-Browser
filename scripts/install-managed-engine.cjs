const path = require('node:path');
const { ManagedEngine } = require('../src/managed-engine.cjs');
async function run() {
  const [archive, directory] = process.argv.slice(2);
  if (!archive || !directory) throw new Error('Usage: node scripts/install-managed-engine.cjs <release.zip> <engine-directory>');
  const manager = new ManagedEngine(path.resolve(directory));
  const status = await manager.install(path.resolve(archive));
  if (!status.ready) throw new Error('Engine installation is incomplete');
  console.log(JSON.stringify(status, null, 2));
}
run().catch(error => { console.error(error); process.exitCode = 1; });
