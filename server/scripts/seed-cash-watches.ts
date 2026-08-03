/**
 * Creates the standing cash watches.
 *
 * A script rather than an API call because there is no REST surface for these
 * yet, and idempotent so it can be re-run to change a limit or a date pool
 * without stacking duplicates.
 */

import 'dotenv/config';
import { and, eq } from 'drizzle-orm';
import { loadConfig } from '../src/config.js';
import { createDatabase } from '../src/db/client.js';
import { cashWatches, users } from '../src/db/schema.js';

/**
 * Both watches cover the same October dates and differ in what counts as an
 * acceptable routing: Beijing has to be non-stop, Shenyang may connect once.
 * They are separate watches rather than one because that limit is the whole
 * difference, and merging them would mean a stop rule that varies by row.
 */
const OCTOBER = [
  { kind: 'range' as const, start: '2026-10-01', end: '2026-10-03' },
  { kind: 'range' as const, start: '2026-10-20', end: '2026-10-30' },
];

/** Premium economy under $1,450; business is a rarer, larger prize at $2,000. */
const LIMITS = { W: 145_000, J: 200_000 };

const WATCHES = [
  {
    name: 'SFO to Beijing, non-stop, premium economy under $1,450',
    origin: 'SFO',
    destination: 'PEK',
    maxStops: 0,
    schedule: '5 9,15,21 * * *',
  },
  {
    name: 'SFO to Shenyang, one stop, premium economy under $1,450',
    origin: 'SFO',
    destination: 'SHE',
    maxStops: 1,
    schedule: '35 9,15,21 * * *',
  },
];

async function main(): Promise<void> {
  const config = loadConfig();
  const handle = createDatabase(config.DATABASE_URL);

  const owner = (await handle.db.select().from(users).limit(1))[0];
  if (owner === undefined) throw new Error('no user yet; start the server once first');

  for (const watch of WATCHES) {
    const existing = await handle.db
      .select({ id: cashWatches.id })
      .from(cashWatches)
      .where(
        and(
          eq(cashWatches.userId, owner.id),
          eq(cashWatches.origin, watch.origin),
          eq(cashWatches.destination, watch.destination),
        ),
      );

    const values = {
      userId: owner.id,
      name: watch.name,
      origin: watch.origin,
      destination: watch.destination,
      maxStops: watch.maxStops,
      dateWindows: OCTOBER,
      limits: LIMITS,
      schedule: watch.schedule,
      enabled: true,
    };

    const found = existing[0];
    if (found === undefined) {
      const [created] = await handle.db
        .insert(cashWatches)
        .values(values)
        .returning({ id: cashWatches.id });
      console.log(`created  ${watch.origin}→${watch.destination}  ${created?.id ?? ''}`);
    } else {
      await handle.db.update(cashWatches).set(values).where(eq(cashWatches.id, found.id));
      console.log(`updated  ${watch.origin}→${watch.destination}  ${found.id}`);
    }
  }

  await handle.close();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
