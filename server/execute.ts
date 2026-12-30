// Runs one command for one signed-in person inside one database transaction.
//   1. Lock the organization row so commands for the same organization run one at a time.
//   2. Resolve the caller from their auth id. The client never tells the server who it is or which organization it is in.
//   3. Load the organization's state, run the engine function, and write only the rows that changed.
//   4. Any engine refusal, constraint violation or trigger error rolls the whole transaction back.
//
// Scaling note: step 3 loads the organization's full data set for every command. That is simple and correct, and fine for
// a firm with thousands of transactions; it is the first thing to narrow (load only the entities a command touches)
// before data volumes grow.
import { seedState } from '../src/domain/seed';
import { emptyState } from '../src/domain/store';
import { DomainError } from '../src/domain/types';
import { runCommand } from '../src/commands';
import { loadState, persistChanges, type Db, type Tx } from './repository';

export interface Session { authUserId: string }
export type CommandResult = { ok: true; result: unknown; written: { inserted: number; updated: number } } | { ok: false; code: string; message: string };

class Refusal extends Error { constructor(public code: string, message: string) { super(message); } }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function executeCommand(db: Db, session: Session, name: string, input: unknown): Promise<CommandResult> {
  try {
    return await db.transaction(async (tx: Tx) => {
      if (!UUID.test(session.authUserId)) throw new Refusal('unauthenticated', 'Not signed in');
      const who = (await tx.query<{ org_id: string; id: string }>('select org_id, id from app_users where auth_user_id = $1', [session.authUserId])).rows[0];
      if (!who) throw new Refusal('no_membership', 'This sign-in is not linked to a user in any organization');
      await tx.query('select id from organizations where id = $1 for update', [who.org_id]);
      const before = await loadState(tx, who.org_id);
      const after = structuredClone(before);
      after.currentUserId = who.id;
      const actor = after.users.find((u) => u.id === who.id);
      if (!actor) throw new Refusal('no_membership', 'User record not found');
      const result = runCommand(after, actor, name, input);
      const written = await persistChanges(tx, who.org_id, before, after);
      return { ok: true as const, result: JSON.parse(JSON.stringify(result ?? null)), written };
    });
  } catch (e) {
    if (e instanceof DomainError || e instanceof Refusal) return { ok: false, code: e.code, message: e.message };
    // Database refusals (constraints, triggers) are a second line of defence; report them without leaking SQL details.
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, code: 'database_refused', message: /immutable|append-only|closed|balance|Separation of duties|duplicate key|violates/i.test(msg) ? msg.split('\n')[0] : 'The change was rejected and nothing was saved' };
  }
}

/** Read path for server-side callers and tests. Browsers read through Supabase with row-level security instead. */
export async function readState(db: Db, orgId: string) { return db.transaction((tx) => loadState(tx, orgId)); }

/**
 * Creates an organization holding the FICTIONAL demonstration company. The data is produced by running the seed's
 * transactions through the engine and then persisted through the same path every command uses.
 */
export async function loadDemoOrganization(db: Db, name = 'Fictional demonstration group'): Promise<string> {
  return db.transaction(async (tx) => {
    const orgId = (await tx.query<{ id: string }>('insert into organizations (name, is_demo) values ($1, true) returning id', [name])).rows[0].id;
    // The seed closes periods last; the database must see postings before the lock, so persist with periods open, then lock.
    const demo = seedState(), locks = demo.closedThrough;
    demo.closedThrough = {};
    await persistChanges(tx, orgId, emptyState(), demo);
    const open = structuredClone(demo); demo.closedThrough = locks;
    await persistChanges(tx, orgId, open, demo);
    return orgId;
  });
}

/** Links a Supabase Auth user to an application user. Done by an administrator, never by the user themself. */
export async function linkAuthUser(db: Db, orgId: string, appUserId: string, authUserId: string): Promise<void> {
  await db.transaction(async (tx) => { await tx.query('update app_users set auth_user_id = $1 where org_id = $2 and id = $3', [authUserId, orgId, appUserId]); });
}
