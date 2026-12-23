/**
 * Grant tournament permission to groups that already run tournaments.
 *
 * WHY
 * ---
 * Groups now need a superadmin's approval (`Group.tournamentEnabled`) to
 * create or manage tournaments (docs/change-logs/2026-12-07_tournament_permission.md).
 * Without this, every group with a tournament in progress would be locked out
 * of it the moment the release goes out.
 *
 * WHAT
 * ----
 * For every group with at least one tournament (`tournaments.groupId`) and
 * `tournamentEnabled` not yet true:
 *   - sets `tournamentEnabled: true`, `tournamentEnabledAt: now`
 *   - records an APPROVED `tournamentpermissionrequests` row, requested by the
 *     group owner, with reviewNote "Granted by migration", so the group screen
 *     shows a history.
 *
 * Tournaments without a group are untouched: they stay with their creator.
 *
 * USAGE
 * -----
 *   npx ts-node scripts/grant-tournament-permission-existing.ts           # dry run
 *   npx ts-node scripts/grant-tournament-permission-existing.ts --apply   # apply
 *
 * Reads MONGODB_URI from .env. Safe to re-run: groups already on are skipped.
 */
import { config as loadEnv } from 'dotenv';
import mongoose from 'mongoose';

loadEnv();

const APPLY = process.argv.includes('--apply');

async function main(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set (check your .env)');
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) throw new Error('No database handle after connecting');

  console.log(
    APPLY ? '=== APPLYING changes ===' : '=== DRY RUN (pass --apply) ===',
  );

  const groupIds = await db
    .collection('tournaments')
    .distinct('groupId', { groupId: { $ne: null } });
  const groups = await db
    .collection('groups')
    .find({ _id: { $in: groupIds }, tournamentEnabled: { $ne: true } })
    .project({ _id: 1, name: 1, ownerId: 1 })
    .toArray();

  console.log(
    `${groupIds.length} groups have tournaments; ${groups.length} need permission.`,
  );
  for (const g of groups) console.log(`  - ${g.name} (${String(g._id)})`);

  if (APPLY && groups.length) {
    const now = new Date();
    await db.collection('groups').updateMany(
      { _id: { $in: groups.map((g) => g._id) } },
      {
        $set: {
          tournamentEnabled: true,
          tournamentEnabledAt: now,
          tournamentEnabledBy: null,
        },
      },
    );
    await db.collection('tournamentpermissionrequests').insertMany(
      groups.map((g) => ({
        groupId: g._id,
        requestedBy: g.ownerId,
        message: '',
        status: 'APPROVED',
        reviewedBy: null,
        reviewedAt: now,
        reviewNote: 'Granted by migration',
        createdAt: now,
        updatedAt: now,
      })),
    );
    console.log(`Granted ${groups.length} groups.`);
  }

  await mongoose.disconnect();
  console.log(APPLY ? 'Done.' : 'Dry run complete.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
