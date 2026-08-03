/**
 * Runs a command with the repo's `.env` loaded and a host-reachable database
 * URL in the environment, named by `--var=` and defaulting to
 * TEST_DATABASE_URL.
 *
 * Two problems, one place. Both are specific to running things on the host
 * rather than in a container, which is where the airline work has to happen.
 *
 * The `.env` file lives at the repo root, and npm runs a workspace script with
 * that *workspace* as the working directory — so `dotenv/config`, which looks
 * in the current directory, finds nothing and every credential reads as unset.
 * That does not fail: the server boots happily on the fixture provider with
 * notifications disabled, announcing both, and looks for all the world like a
 * configuration problem in `.env` rather than a file that was never opened.
 * Real environment variables still win, so nothing here overrides a value
 * deliberately exported by the caller.
 *
 * And DATABASE_URL in `.env` names the compose network, which resolves only
 * from inside a container. Building the host equivalent here keeps the password
 * out of shell word-splitting and percent-encodes it, so a generated password
 * cannot silently produce an unparseable connection string. The variable name
 * is a parameter because tests read TEST_DATABASE_URL while the server itself
 * needs DATABASE_URL.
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

const argv = process.argv.slice(2);
const named = argv[0]?.startsWith('--var=') ? argv[0].slice('--var='.length) : null;
const [command, ...args] = named ? argv.slice(1) : argv;

if (!command) {
  console.error('Usage: node scripts/with-env.mjs [--var=NAME] <command> [args...]');
  process.exit(1);
}

const child = spawn(command, args, {
  cwd: root,
  stdio: 'inherit',
  env: { ...env, ...process.env, [named || 'TEST_DATABASE_URL']: url },
});
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
