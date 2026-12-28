import { defineEntity, p, type InferEntity } from '@mikro-orm/core';
import { randomUUID } from 'node:crypto';
import type { AssignmentRole, Profile } from '../member.types';
import type { Category } from '../organization';
const id = () =>
  p
    .uuid()
    .primary()
    .onCreate(() => randomUUID());
const created = () => p.datetime().onCreate(() => new Date());
export const LocalStructure = defineEntity({
  name: 'LocalStructure',
  tableName: 'local_structures',
  properties: {
    id: p.string().primary(),
    name: p.string(),
    forming: p.boolean().default(false),
  },
});
export type LocalStructure = InferEntity<typeof LocalStructure>;
export const ScoutUnit = defineEntity({
  name: 'ScoutUnit',
  tableName: 'scout_units',
  properties: {
    id: id(),
    name: p.string(),
    branch: p.string().$type<Category>(),
    fixed: p.boolean().default(false),
    structureId: p.string().default('cluj'),
    structureConfirmed: p.boolean().default(false),
    parentId: p.uuid().nullable(),
    graduationYear: p.integer().nullable(),
    orgoId: p.integer().nullable().unique(),
    archived: p.boolean().default(false),
    createdAt: created(),
  },
});
export type ScoutUnit = InferEntity<typeof ScoutUnit>;
export const ScoutSubunit = defineEntity({
  name: 'ScoutSubunit',
  tableName: 'scout_subunits',
  properties: {
    id: id(),
    name: p.string(),
    branch: p.string().$type<Category>(),
    structureId: p.string(),
    structureConfirmed: p.boolean().default(true),
    parentId: p.uuid(),
    graduationYear: p.integer().nullable(),
    orgoId: p.integer().nullable().unique(),
    archived: p.boolean().default(false),
    createdAt: created(),
  },
});
export type ScoutSubunit = InferEntity<typeof ScoutSubunit>;
export const ScoutUnitSource = defineEntity({
  name: 'ScoutUnitSource',
  tableName: 'scout_unit_sources',
  properties: {
    id: p.integer().primary(),
    unitId: p.uuid(),
    groupId: p.uuid().nullable(),
  },
});
export const ScoutMember = defineEntity({
  name: 'ScoutMember',
  tableName: 'scout_members',
  properties: {
    id: id(),
    orgoId: p.integer().nullable().unique(),
    accountId: p.integer().nullable().unique(),
    supersededById: p.uuid().nullable(),
    localAccessEnabled: p.boolean().default(false),
    localAccessGrantedAt: p.datetime().nullable(),
    localAccessGrantedBy: p.integer().nullable(),
    localAccessReason: p.text().nullable(),
    name: p.string(),
    birthDate: p.string().nullable(),
    structureId: p.string().default('cluj'),
    structureConfirmed: p.boolean().default(false),
    grade: p.integer().nullable(),
    unitId: p.uuid().nullable(),
    groupId: p.uuid().nullable(),
    status: p.string().default('active'),
    adultKind: p.string().nullable(),
    promiseDate: p.string().nullable(),
    promiseSource: p.string().nullable(),
    branch: p.string().nullable(),
    category: p.string().$type<Category>().nullable(),
    categoryReview: p.boolean().default(false),
    orgoProfile: p.json<Record<string, unknown>>().onCreate(() => ({})),
    orgoBase: p.json<Record<string, unknown>>().onCreate(() => ({})),
    orgoConflicts: p
      .json<Record<string, { local: unknown; remote: unknown }>>()
      .onCreate(() => ({})),
    profile: p.json<Profile>(),
    revision: p.integer().default(1),
    remote: p.json<Record<string, unknown>>().onCreate(() => ({})),
    lastProgressionYear: p.integer().nullable(),
    skipProgressionYear: p.integer().nullable(),
    feeResumePeriod: p.string().nullable(),
    createdAt: created(),
    updatedAt: created(),
  },
});
export type ScoutMember = InferEntity<typeof ScoutMember>;
export const ScoutAssignment = defineEntity({
  name: 'ScoutAssignment',
  tableName: 'scout_assignments',
  properties: {
    id: id(),
    memberId: p.uuid(),
    unitId: p.uuid().nullable(),
    structureId: p.string().nullable(),
    groupId: p.uuid().nullable(),
    role: p.string().$type<AssignmentRole>(),
    parentAssignmentId: p.uuid().nullable(),
    expiresAt: p.datetime().nullable(),
    orgoRoleId: p.integer().nullable(),
    canEdit: p.boolean().default(false),
    canSeeFees: p.boolean().default(false),
    canSeeSensitive: p.boolean().default(false),
    startedAt: created(),
    endedAt: p.datetime().nullable(),
    actorId: p.integer(),
  },
});
export type ScoutAssignment = InferEntity<typeof ScoutAssignment>;
export const ScoutNote = defineEntity({
  name: 'ScoutNote',
  tableName: 'scout_notes',
  properties: {
    id: id(),
    memberId: p.uuid(),
    authorId: p.integer(),
    body: p.text(),
    createdAt: created(),
  },
});
export type ScoutNote = InferEntity<typeof ScoutNote>;
export const MemberSync = defineEntity({
  name: 'MemberSync',
  tableName: 'member_sync_operations',
  properties: {
    id: id(),
    memberId: p.uuid(),
    revision: p.integer(),
    actorId: p.integer().nullable(),
    kind: p.string(),
    state: p.string().default('pending'),
    message: p.text(),
    payload: p.json<Record<string, unknown>>(),
    baseline: p.json<Record<string, unknown>>(),
    createdAt: created(),
    completedAt: p.datetime().nullable(),
    claimedAt: p.datetime().nullable(),
    claimToken: p.uuid().nullable(),
    attempts: p.integer().default(0),
    nextAttemptAt: p.datetime().nullable(),
  },
});
export type MemberSync = InferEntity<typeof MemberSync>;
export const MemberTransition = defineEntity({
  name: 'MemberTransition',
  tableName: 'member_transitions',
  uniques: [{ properties: ['memberId', 'year'] }],
  properties: {
    id: id(),
    memberId: p.uuid(),
    year: p.integer(),
    state: p.string(),
    message: p.text(),
    createdAt: created(),
  },
});
export type MemberTransition = InferEntity<typeof MemberTransition>;
export const MemberSettings = defineEntity({
  name: 'MemberSettings',
  tableName: 'member_settings',
  properties: {
    id: p.string().primary(),
    progressionEnabled: p.boolean().default(false),
    lastOrgoRefresh: p.datetime().nullable(),
    refreshToken: p.uuid().nullable(),
    refreshClaimedAt: p.datetime().nullable(),
    refreshState: p.string().default('idle'),
    refreshMessage: p.text().nullable(),
    refreshRetryAt: p.datetime().nullable(),
  },
});
export const MemberNotice = defineEntity({
  name: 'MemberNotice',
  tableName: 'member_notices',
  properties: {
    id: id(),
    unitId: p.uuid(),
    memberId: p.uuid(),
    createdAt: created(),
  },
});
export const MemberFamilyLink = defineEntity({
  name: 'MemberFamilyLink',
  tableName: 'member_family_links',
  uniques: [{ properties: ['familyId', 'ordinal'] }],
  properties: {
    memberId: p.uuid().primary(),
    familyId: p.uuid(),
    ordinal: p.integer(),
    sourceApplicationId: p.uuid().nullable().unique(),
    plan: p.string().nullable(),
    priceReference: p.string().nullable(),
    priceConfirmedAt: p.datetime().nullable(),
    actorId: p.integer().nullable(),
    createdAt: created(),
  },
});
export type MemberFamilyLink = InferEntity<typeof MemberFamilyLink>;
export const MEMBER_ENTITIES = [
  MemberFamilyLink,
  LocalStructure,
  ScoutUnit,
  ScoutSubunit,
  ScoutUnitSource,
  ScoutMember,
  ScoutAssignment,
  ScoutNote,
  MemberSync,
  MemberTransition,
  MemberSettings,
  MemberNotice,
];
