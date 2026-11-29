import { cp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Copy only distributable presentation assets; private local price bundles are separately served.
for (const name of ['mark.svg', 'licenses'])
  await cp(join('public', name), join('dist', name), { recursive: true });
const licensePackages = ['react', 'react-dom', 'scheduler', 'zustand', 'lucide-react'];
const notices = await Promise.all(
  licensePackages.map(
    async (name) => name + '\n\n' + (await readFile(join('node_modules', name, 'LICENSE'), 'utf8')),
  ),
);
await writeFile('dist/licenses/runtime-notices.txt', notices.join('\n\n'));
const manifest = JSON.parse(await readFile('dist/.openai/hosting.json', 'utf8'));
if (manifest.static?.directory !== 'dist') throw Error('Unexpected Sites static configuration');
await stat('dist/index.html');
async function files(dir) {
  const items = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    items.map((x) => (x.isDirectory() ? files(join(dir, x.name)) : [join(dir, x.name)])),
  );
  return nested.flat();
}
const entries = await files('dist');
if (
  entries.some(
    (p) =>
      /\.(?:gz|csv|db|duckdb|parquet|sqlite|zip|jsonl|mpk)$/i.test(p) ||
      (p.endsWith('.json') && p !== join('dist', '.openai', 'hosting.json')),
  )
)
  throw Error('Unexpected data file in dist');
console.log(
  'Verified Sites static output, bundled assets and license notices (' + entries.length + ' files).',
);
