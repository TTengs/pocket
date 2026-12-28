const fs = require('node:fs');
const path = require('node:path');

const samplesDir = path.join(__dirname, '..', 'public', 'samples');
const manifestPath = path.join(__dirname, '..', 'public', 'manifest.json');

const tabs = fs
  .readdirSync(samplesDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.gp'))
  .map((entry) => entry.name)
  .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  .map((filename) => {
    const name = filename.replace(/\.gp$/i, '').trim();
    return {
      name,
      url: `/samples/${encodeURIComponent(filename)}`,
    };
  });

fs.writeFileSync(manifestPath, `${JSON.stringify(tabs, null, 2)}\n`);
