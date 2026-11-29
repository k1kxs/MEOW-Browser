const fs = require('node:fs');
const path = require('node:path');

function createResultsDirectory(prefix) {
  fs.mkdirSync(path.dirname(prefix), { recursive: true });
  return fs.mkdtempSync(prefix);
}

module.exports = { createResultsDirectory };
