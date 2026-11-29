// Child-process fixture: trusts a local test CA only for this process.
const { startProxy } = require('../src/proxy.cjs');
const http = require('node:http');
async function run() {
  const bridge = await startProxy({ protocol: 'https', host: '127.0.0.1', port: Number(process.argv[2]), username: 'user', password: 'pass' });
  try {
    const result = await new Promise((resolve, reject) => {
      const request = http.get(bridge.url, { path: 'http://upstream-only.invalid/proxy-test' }, response => {
        let body = ''; response.on('data', chunk => body += chunk); response.on('end', () => resolve({status:response.statusCode,body}));
      });
      request.on('error', reject); request.setTimeout(5000, () => request.destroy(new Error('timeout')));
    });
    console.log(JSON.stringify(result));
  } finally { await bridge.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
