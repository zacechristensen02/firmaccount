// Administration: entities, users and approval workflow configuration.
import { assertRole, audit, fail, instantiateCoa, must, nextId } from './core';
import type { ApprovalTier, Entity, EntityKind, ID, Role, State, User } from './types';

export function createEntity(s: State, actor: User, input: { name: string; kind: EntityKind; description: string }): Entity {
  assertRole(actor, 'create legal entities', 'controller', 'executive');
  const name = input.name.trim();
  if (!name) fail('name_required', 'Entity name is required');
  if (s.entities.some((e) => e.name.toLowerCase() === name.toLowerCase())) fail('duplicate_entity', `Entity "${name}" already exists`);
  const e: Entity = { id: nextId(s, 'E'), name, kind: input.kind, description: input.description.trim(), owners: [{ ownerName: 'Not yet recorded', bps: 10000 }], fictional: true };
  s.entities.push(e);
  instantiateCoa(s, e.id); // every entity gets its own chart of accounts and therefore its own ledger
  // Users with explicit entity lists do NOT gain access automatically; an administrator must grant it.
  audit(s, actor.id, 'entity.create', `${e.name} (${e.kind})`, { entityId: e.id, ref: e.id });
  return e;
}

const ROLES: Role[] = ['accounting', 'pm', 'controller', 'executive', 'admin'];
export function updateUserAccess(s: State, actor: User, userId: ID, roles: Role[], entityIds: ID[] | 'all'): void {
  assertRole(actor, 'change user permissions'); // admin only: assertRole with no roles passes only for admins
  const u = must(s.users.find((x) => x.id === userId), 'User');
  if (roles.some((r) => !ROLES.includes(r))) fail('bad_role', 'Unknown role');
  if (u.id === actor.id && !roles.includes('admin')) fail('self_lockout', 'You cannot remove your own administrator role');
  u.roles = roles; u.entityIds = entityIds;
  audit(s, actor.id, 'user.update_access', `${u.name}: roles [${roles.join(', ')}], entities ${entityIds === 'all' ? 'all' : `[${entityIds.join(', ')}]`}`, { ref: u.id });
}

export function setApprovalTiers(s: State, actor: User, tiers: ApprovalTier[]): void {
  assertRole(actor, 'change approval workflows', 'controller', 'executive');
  if (!tiers.length || tiers[tiers.length - 1].upTo !== null) fail('bad_tiers', 'The last tier must have no upper limit');
  let prev = 0;
  tiers.forEach((t, i) => {
    if (!t.roles.length) fail('bad_tiers', `Tier ${i + 1} needs at least one approver role`);
    if (t.upTo !== null) { if (!Number.isSafeInteger(t.upTo) || t.upTo <= prev) fail('bad_tiers', 'Tier limits must increase from one tier to the next'); prev = t.upTo; }
    else if (i !== tiers.length - 1) fail('bad_tiers', 'Only the last tier may be unlimited');
  });
  s.approvalTiers = tiers;
  audit(s, actor.id, 'workflow.update', tiers.map((t) => `${t.upTo === null ? 'above' : `≤ ${t.upTo / 100}`}: ${t.roles.join('+')}`).join('; '));
}
