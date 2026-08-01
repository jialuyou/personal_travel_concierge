/**
 * Runs a command with TEST_DATABASE_URL pointing at the compose database.
 *
 * Building the URL here rather than in an npm script keeps the password out of
 * shell word-splitting and tilde expansion, and percent-encodes it so a
 * generated password cannot silently produce an unparseable connection string.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let env;
try {
  env = parse(readFileSync(join(root, '.env')));
} catch {
  console.error('No .env found. Copy .env.example to .env first.');
  process.exit(1);
}

const user = env.POSTGRES_USER || 'ptc';
const password = env.POSTGRES_PASSWORD;
const database = env.POSTGRES_DB || 'ptc';
const port = env.POSTGRES_PORT || '5432';

if (!password) {
  console.error('POSTGRES_PASSWORD is not set in .env.');
  process.exit(1);
}

const url = `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/${encodeURIComponent(database)}`;

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('Usage: node scripts/with-test-db.mjs <command> [args...]');
  process.exit(1);
}

const child = spawn(command, args, {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, TEST_DATABASE_URL: url },
});
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
