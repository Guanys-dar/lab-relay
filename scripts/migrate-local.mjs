import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import './sites-env.mjs';

// Use Wrangler's migration ledger, so this command is safe to repeat.
// This only touches the local preview database, never a hosted database.
const root = process.cwd();
let built;
try {
  built = JSON.parse(await readFile(resolve(root, 'dist/server/wrangler.json'), 'utf8'));
} catch {
  throw new Error('Run npm run build before npm run db:migrate:local.');
}
const database = built.d1_databases?.find((entry) => entry.binding === 'DB');
if (!database) throw new Error('The build must contain the DB binding.');
const config = {
  name: 'lab-relay-local-migrations',
  compatibility_date: '2026-05-15',
  d1_databases: [{ ...database, migrations_dir: resolve(root, 'drizzle') }],
};
await mkdir(resolve(root, '.sites-runtime'), { recursive: true });
const configPath = resolve(root, '.sites-runtime/migrations.wrangler.json');
await writeFile(configPath, JSON.stringify(config, null, 2));
const result = spawnSync(process.execPath, [
  resolve(root, 'node_modules/wrangler/bin/wrangler.js'),
  'd1', 'migrations', 'apply', 'DB', '--local', '--config', configPath,
  '--persist-to', resolve(root, '.wrangler/state'),
], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
