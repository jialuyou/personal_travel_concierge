/**
 * These launch a real Chromium and are skipped unless BROWSER_TESTS is set,
 * for the same reason the database tests are skipped without a database: a
 * suite that silently needs a browser is a suite that fails on someone else's
 * machine for reasons that have nothing to do with their change.
 *
 *   BROWSER_TESTS=1 npm --workspace server run test
 */

import { lstat, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../../../../logger.js';
import { BrowserSession, releaseAbandonedLock } from './session.js';

const enabled = process.env.BROWSER_TESTS !== undefined;
const log = createLogger('silent', false);

/**
 * No browser needed: the lock is a symlink naming its holder, so an abandoned
 * profile can be staged exactly as a killed Chromium leaves one.
 */
describe('releaseAbandonedLock', () => {
  let directory = '';

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ptc-lock-'));
  });

  afterEach(async () => {
    await rm(join(directory, 'SingletonLock'), { force: true });
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const lock = () => join(directory, 'SingletonLock');

  // `lstat`, not `access`: the lock points at a process that does not exist, so
  // anything following the link reports it missing while it is sitting there.
  const present = async () => {
    try {
      await lstat(lock());
      return true;
    } catch {
      return false;
    }
  };

  /** A pid no process can hold, which is what a killed monitor leaves behind. */
  it('clears a lock whose process is gone', async () => {
    await symlink(`${hostname()}-2147483640`, lock());
    await releaseAbandonedLock(directory, log);
    expect(await present()).toBe(false);
  });

  /**
   * The dangerous direction. Removing a live browser's lock invites two
   * Chromiums onto one profile, which corrupts it rather than failing.
   */
  it('leaves a lock whose process is still running', async () => {
    await symlink(`${hostname()}-${process.pid}`, lock());
    await releaseAbandonedLock(directory, log);
    expect(await present()).toBe(true);
  });

  /** A pid means nothing on a machine that is not the one that wrote it. */
  it('leaves a lock written by another machine', async () => {
    await symlink('some-other-host-2147483640', lock());
    await releaseAbandonedLock(directory, log);
    expect(await present()).toBe(true);
  });

  it('does nothing to a profile that has no lock', async () => {
    await expect(releaseAbandonedLock(directory, log)).resolves.toBeUndefined();
  });
});

describe.skipIf(!enabled)('BrowserSession storage state', () => {
  let directory = '';

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ptc-session-'));
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  /**
   * The whole point of the saved session: something set in one process is
   * still there in the next one. A cookie stands in for the sign-in, which
   * cannot be tested without an account.
   */
  it('carries cookies across separate sessions', async () => {
    const path = join(directory, 'united.json');

    const first = new BrowserSession({ headless: true, log, storageStatePath: path });
    await first.withPage(async (page) => {
      await page.goto('https://example.com', { waitUntil: 'domcontentloaded' });
      await page.context().addCookies([
        { name: 'ptc_test', value: 'kept', domain: 'example.com', path: '/' },
      ]);
    });
    await first.close();

    const saved = JSON.parse(await readFile(path, 'utf8')) as { cookies?: unknown };
    expect(Array.isArray(saved.cookies)).toBe(true);

    const second = new BrowserSession({ headless: true, log, storageStatePath: path });
    const names = await second.withPage(async (page) => {
      await page.goto('https://example.com', { waitUntil: 'domcontentloaded' });
      return (await page.context().cookies()).map((cookie) => cookie.name);
    });
    await second.close();

    expect(names).toContain('ptc_test');
  }, 60_000);

  /** Recycling drops a flagged context, not the sign-in that made it useful. */
  it('keeps the saved session across a recycle', async () => {
    const path = join(directory, 'recycle.json');

    const session = new BrowserSession({ headless: true, log, storageStatePath: path });
    await session.withPage(async (page) => {
      await page.goto('https://example.com', { waitUntil: 'domcontentloaded' });
      await page.context().addCookies([
        { name: 'ptc_recycle', value: 'kept', domain: 'example.com', path: '/' },
      ]);
    });
    await session.saveState();
    await session.recycle();

    const names = await session.withPage(async (page) => {
      await page.goto('https://example.com', { waitUntil: 'domcontentloaded' });
      return (await page.context().cookies()).map((cookie) => cookie.name);
    });
    await session.close();

    expect(names).toContain('ptc_recycle');
  }, 60_000);

  it('starts signed out when no session has been captured', async () => {
    const session = new BrowserSession({
      headless: true,
      log,
      storageStatePath: join(directory, 'absent.json'),
    });
    const names = await session.withPage(async (page) => {
      await page.goto('https://example.com', { waitUntil: 'domcontentloaded' });
      return (await page.context().cookies()).map((cookie) => cookie.name);
    });
    await session.close();

    expect(names).not.toContain('ptc_test');
  }, 60_000);
});
