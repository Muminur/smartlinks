import '../config/env'; // Loads and validates backend/.env before anything reads it
import mongoose, { Types } from 'mongoose';
import { connectDB, disconnectDB } from '../config/database';
import '../models';
import '../models/webhook.model'; // Not part of the models index
import Link from '../models/link.model';
import User from '../models/user.model';
import { logger } from '../utils/logger';

/**
 * Maintenance an operator runs by hand. Both commands only report what they would change
 * unless --apply is given, and can be run again at any time.
 *
 *   sync-indexes   drop indexes the models no longer declare and create missing ones
 *   recount-links  set every user's link counter to their number of active links
 */

const COMMANDS = ['sync-indexes', 'recount-links'] as const;
const USAGE = `Usage: maintenance <${COMMANDS.join(' | ')}> [--apply]`;
const BATCH_SIZE = 500;

type Command = (typeof COMMANDS)[number];

export interface IndexChanges {
  model: string;
  toDrop: string[];
  toCreate: string[];
}

export interface RecountResult {
  checked: number;
  /** Wrong counters: corrected with --apply, otherwise only found */
  corrected: number;
  /** Counters that changed during the count and were left alone; run again for these */
  skipped: number;
}

export const parseArgs = (args: string[]): { command: Command; apply: boolean } => {
  const [command, ...flags] = args;
  if (!COMMANDS.includes(command as Command) || flags.some((flag) => flag !== '--apply')) {
    throw new Error(USAGE);
  }
  return { command: command as Command, apply: flags.length > 0 };
};

/**
 * Compare the indexes of every model with the database. Returns the models that differ.
 * MongoDB's own _id index is never part of the comparison.
 */
export const syncIndexes = async (apply: boolean): Promise<IndexChanges[]> => {
  const changes: IndexChanges[] = [];
  for (const model of Object.values(mongoose.models)) {
    const { toDrop, toCreate } = await model.diffIndexes();
    if (toDrop.length === 0 && toCreate.length === 0) continue;

    const change = {
      model: model.modelName,
      toDrop: toDrop.map(String),
      toCreate: toCreate.map((keys: unknown) => JSON.stringify(keys)),
    };
    changes.push(change);
    const verb = apply ? '' : 'would ';
    for (const name of change.toDrop) logger.info(`${change.model}: ${verb}drop ${name}`);
    for (const keys of change.toCreate) logger.info(`${change.model}: ${verb}create ${keys}`);

    if (apply) {
      await model.syncIndexes();
    }
  }
  return changes;
};

/**
 * Recompute the counters in batches of users. A counter is replaced only if it still has
 * the value it had before the count, so that links created meanwhile are not lost.
 */
export const recountLinks = async (
  apply: boolean,
  batchSize = BATCH_SIZE
): Promise<RecountResult> => {
  const result: RecountResult = { checked: 0, corrected: 0, skipped: 0 };
  let lastId: Types.ObjectId | undefined;

  for (;;) {
    const users = await User.find(lastId ? { _id: { $gt: lastId } } : {})
      .select('quota.linksCreated')
      .sort({ _id: 1 })
      .limit(batchSize)
      .lean();
    if (users.length === 0) return result;
    lastId = users[users.length - 1]._id as Types.ObjectId;

    const groups: Array<{ _id: Types.ObjectId; count: number }> = await Link.aggregate([
      { $match: { userId: { $in: users.map(({ _id }) => _id) }, isActive: true } },
      { $group: { _id: '$userId', count: { $sum: 1 } } },
    ]);
    const counts = new Map(groups.map(({ _id, count }) => [String(_id), count]));

    for (const user of users) {
      result.checked += 1;
      const actual = counts.get(String(user._id)) ?? 0;
      const stored = user.quota?.linksCreated ?? null;
      if (stored === actual) continue;

      if (apply) {
        const { modifiedCount } = await User.updateOne(
          { _id: user._id, 'quota.linksCreated': stored },
          { $set: { 'quota.linksCreated': actual } }
        );
        if (modifiedCount === 0) {
          result.skipped += 1;
          continue;
        }
      }
      result.corrected += 1;
    }
  }
};

const main = async (): Promise<void> => {
  try {
    const { command, apply } = parseArgs(process.argv.slice(2));

    // Connecting must not create anything by itself: that is what --apply is for
    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
    await connectDB();
    const { host, name } = mongoose.connection;
    logger.info(`Target: database "${name}" on ${host} (${apply ? 'APPLYING CHANGES' : 'dry run'})`);

    if (command === 'sync-indexes') {
      const changes = await syncIndexes(apply);
      logger.info(`${changes.length} collection(s) ${apply ? 'changed' : 'need changes'}`);
    } else {
      const { checked, corrected, skipped } = await recountLinks(apply);
      logger.info(
        `${checked} user(s) checked, ${corrected} counter(s) ${apply ? 'corrected' : 'wrong'}` +
          (skipped > 0 ? `, ${skipped} changed meanwhile: run again` : '')
      );
    }
    if (!apply) {
      logger.info('Nothing was changed. Add --apply to write.');
    }
  } catch (error) {
    // Only the message: driver errors can carry the connection string
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`Maintenance failed: ${message.replace(/\/\/[^/\s]*@/g, '//<credentials>@')}`);
    process.exitCode = 1;
  } finally {
    await disconnectDB();
  }
};

if (require.main === module) {
  void main();
}
