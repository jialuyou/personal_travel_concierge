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
 *
 * `--scratch` points the command at a separate, expendable database, created on
 * demand. The database-backed tests begin by truncating every table, and they
 * used to be handed the same URL the monitor runs on: one `npm run test:db`
 * deleted the saved search jobs, the preferences behind them, and the record of
 * every email ever sent. Nothing warned, because from the tests' point of view
 * an empty database is the correct starting state. Since this script is the
 * only thing that sets TEST_DATABASE_URL, keeping the two apart here keeps them
 * apart everywhere.
 */

import { spawn, spawnSync } from 'node:child_process';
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

const argv = process.argv.slice(2);
const flags = [];
while (argv[0]?.startsWith('--')) flags.push(argv.shift());
const named = flags.find((flag) => flag.startsWith('--var='))?.slice('--var='.length) ?? null;
const scratch = flags.includes('--scratch');
const [command, ...args] = argv;

if (!command) {
  console.error('Usage: node scripts/with-env.mjs [--var=NAME] [--scratch] <command> [args...]');
  process.exit(1);
}

const target = scratch ? `${database}_scratch` : database;
if (scratch) ensureDatabase(target);

const url = `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/${encodeURIComponent(target)}`;

/**
 * Creates the database if it is not already there. `CREATE DATABASE` cannot run
 * inside the transaction an `IF NOT EXISTS` would need, so an existing database
 * is reported as an error and recognised rather than avoided.
 */
function ensureDatabase(name) {
  const result = spawnSync(
    'docker',
    [
      ...['compose', 'exec', '-T', '-e', `PGPASSWORD=${password}`, 'db'],
      ...['psql', '-U', user, '-d', 'postgres', '-c', `create database "${name}"`],
    ],
    { cwd: root, encoding: 'utf8' },
  );

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status === 0 || output.includes('already exists')) return;
  console.error(`Could not create the scratch database ${name}:\n${output.trim()}`);
  process.exit(1);
}

const child = spawn(command, args, {
  cwd: root,
  stdio: 'inherit',
  env: { ...env, ...process.env, [named || 'TEST_DATABASE_URL']: url },
});
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
