import { appendAudit } from "./audit.js";
import { makeId, nowIso, normalizeText } from "./domain.js";

export const GLOBAL_PERMISSIONS = Object.freeze([
  "identity.read",
  "role.assign",
  "access.approve",
  "collection.manage",
  "policy.read",
  "policy.draft",
  "policy.approve",
  "policy.activate",
  "retention.manage",
  "model.manage",
  "ai.manage",
  "audit.read",
  "audit.export",
  "audit.verify",
  "audit.download",
  "audit.revoke",
  "audit.content_export.approve"
]);

export const COLLECTION_PERMISSIONS = Object.freeze([
  "document.read",
  "document.ingest",
  "question.ask",
  "generation.create",
  "audit.metadata",
  "audit.content_export",
  "collection.manage"
]);

export const ACCESS_LEVELS = Object.freeze({
  viewer: ["document.read", "question.ask", "audit.metadata"],
  contributor: ["document.read", "document.ingest", "question.ask", "generation.create", "audit.metadata"],
  manager: COLLECTION_PERMISSIONS.filter((permission) => permission !== "audit.content_export")
});

const DEFAULT_ROLES = Object.freeze([
  {
    id: "role_platform_admin",
    name: "platform_admin",
    label: "Administrateur plateforme",
    permissions: GLOBAL_PERMISSIONS.filter((permission) => permission !== "audit.read" && !permission.startsWith("audit.")),
    system: true
  },
  {
    id: "role_auditor",
    name: "auditor",
    label: "Auditeur",
    permissions: ["access.approve", "audit.read", "audit.export", "audit.verify", "audit.download", "audit.revoke", "audit.content_export.approve"],
    system: true
  },
  {
    id: "role_viewer",
    name: "viewer",
    label: "Lecteur",
    permissions: [],
    system: true
  },
  {
    id: "role_contributor",
    name: "contributor",
    label: "Contributeur",
    permissions: [],
    system: true
  }
]);

const DEFAULT_USERS = Object.freeze([
  {
    id: "user_demo",
    email: "admin@example.local",
    display_name: "Administrateur local",
    status: "active",
    identity_provider: "local",
    idp_subject: "local:user_demo",
    role_ids: ["role_platform_admin", "role_auditor"]
  },
  {
    id: "user_auditor",
    email: "audit@example.local",
    display_name: "Auditeur local",
    status: "active",
    identity_provider: "local",
    idp_subject: "local:user_auditor",
    role_ids: ["role_auditor"]
  },
  {
    id: "user_ops",
    email: "operations@example.local",
    display_name: "Contributeur operations",
    status: "active",
    identity_provider: "local",
    idp_subject: "local:user_ops",
    role_ids: ["role_contributor"]
  },
  {
    id: "user_suspended",
    email: "suspended@example.local",
    display_name: "Compte suspendu",
    status: "suspended",
    identity_provider: "local",
    idp_subject: "local:user_suspended",
    role_ids: ["role_viewer"]
  }
]);

const DEFAULT_GRANTS = Object.freeze([
  grant("grant_demo_policy", "user_demo", "col_policy", "manager", true),
  grant("grant_demo_ops", "user_demo", "col_ops", "manager", true),
  grant("grant_auditor_policy", "user_auditor", "col_policy", "viewer", false),
  grant("grant_ops_ops", "user_ops", "col_ops", "contributor", false),
  grant("grant_suspended_policy", "user_suspended", "col_policy", "viewer", false)
]);

const PRIVILEGED_ROLE_IDS = Object.freeze(["role_platform_admin", "role_auditor"]);

export function createAuthorizationSeed() {
  return {
    roles: structuredClone(DEFAULT_ROLES),
    users: structuredClone(DEFAULT_USERS),
    collectionGrants: structuredClone(DEFAULT_GRANTS)
  };
}

export function ensureAuthorizationState(store) {
  const defaults = createAuthorizationSeed();
  store.roles = mergeSystemRoles(defaults.roles, store.roles);
  store.users = mergeById(defaults.users, store.users, true).map(normalizeUserRecord);
  store.collectionGrants = mergeById(defaults.collectionGrants, store.collectionGrants).map(normalizeGrantRecord);
  return store;
}

export function authenticateRequest(store, headers = {}, options = {}) {
  ensureAuthorizationState(store);
  const mode = options.mode ?? process.env.DOSSIER_AUTH_MODE ?? "local_trusted";
  const requestedUserId = normalizeText(headers["x-dossier-user"]);
  if (!requestedUserId && mode === "required") {
    throw authorizationError(401, "authentication_required", "An authenticated application identity is required.");
  }
  const userId = requestedUserId || process.env.DOSSIER_LOCAL_USER || "user_demo";
  const user = store.users.find((candidate) => candidate.id === userId);
  if (!user) throw authorizationError(401, "identity_unknown", "The application identity is unknown.");
  if (user.status !== "active") throw authorizationError(403, "identity_inactive", "The application identity is inactive.");
  return buildActor(store, user);
}

export function buildActor(store, user) {
  ensureAuthorizationState(store);
  const roleIds = new Set(user.role_ids ?? legacyRoleIds(store, user.role));
  const roles = store.roles.filter((role) => roleIds.has(role.id));
  const globalPermissions = [...new Set(roles.flatMap((role) => role.permissions ?? []))].sort();
  const grants = store.collectionGrants
    .filter((grantItem) => grantItem.user_id === user.id && grantItem.status === "active")
    .map((grantItem) => ({ ...grantItem, permissions: [...grantItem.permissions].sort() }));
  return {
    id: user.id,
    email: user.email,
    display_name: user.display_name,
    identity_provider: user.identity_provider,
    idp_subject: user.idp_subject,
    role_ids: [...roleIds],
    roles: roles.map((role) => role.name),
    global_permissions: globalPermissions,
    collection_grants: grants
  };
}

export function requireGlobalPermission(actor, permission) {
  if (actor.global_permissions.includes(permission)) return actor;
  throw authorizationError(403, "permission_denied", `Permission required: ${permission}.`);
}

export function requireCollectionPermission(actor, collectionId, permission) {
  const grantItem = actor.collection_grants.find((grantRecord) => grantRecord.collection_id === collectionId);
  if (grantItem?.permissions.includes(permission)) return grantItem;
  throw authorizationError(403, "collection_access_denied", `Collection permission required: ${permission}.`);
}

export function collectionIdsForPermission(actor, permission) {
  return actor.collection_grants
    .filter((grantItem) => grantItem.permissions.includes(permission))
    .map((grantItem) => grantItem.collection_id);
}

export function canAccessCollection(actor, collectionId, permission) {
  return actor.collection_grants.some((grantItem) =>
    grantItem.collection_id === collectionId && grantItem.permissions.includes(permission));
}

export function requireEveryCollection(actor, collectionIds, permission) {
  const uniqueIds = [...new Set(collectionIds.filter(Boolean))];
  for (const collectionId of uniqueIds) requireCollectionPermission(actor, collectionId, permission);
  return uniqueIds;
}

export function accessOverview(store, actor) {
  requireGlobalPermission(actor, "identity.read");
  ensureAuthorizationState(store);
  return {
    authentication: {
      mode: process.env.DOSSIER_AUTH_MODE ?? "local_trusted",
      oidc_ready: true,
      password_storage: false,
      current_identity_id: actor.id
    },
    users: store.users.map((user) => ({
      id: user.id,
      email: user.email,
      display_name: user.display_name,
      status: user.status,
      identity_provider: user.identity_provider,
      idp_subject: user.idp_subject,
      role_ids: user.role_ids ?? [],
      privileged_role_request: user.privileged_role_request ? { ...user.privileged_role_request, role_ids: [...user.privileged_role_request.role_ids] } : null,
      revision: user.revision,
      updated_at: user.updated_at
    })),
    roles: store.roles.map((role) => ({
      id: role.id,
      name: role.name,
      label: role.label,
      permissions: role.permissions,
      system: role.system
    })),
    access_levels: Object.keys(ACCESS_LEVELS),
    collection_grants: store.collectionGrants.map((grantItem) => ({ ...grantItem })),
    pending_content_export_approvals: store.collectionGrants
      .filter((grantItem) => grantItem.content_export_request?.status === "pending")
      .map((grantItem) => ({
        grant_id: grantItem.id,
        user_id: grantItem.user_id,
        collection_id: grantItem.collection_id,
        requested_by: grantItem.content_export_request.requested_by,
        requested_at: grantItem.content_export_request.requested_at,
        justification: grantItem.content_export_request.justification,
        revision: grantItem.revision
      })),
    pending_privileged_role_approvals: store.users
      .filter((user) => user.privileged_role_request?.status === "pending")
      .map((user) => ({
        user_id: user.id,
        role_ids: [...user.privileged_role_request.role_ids],
        requested_by: user.privileged_role_request.requested_by,
        requested_at: user.privileged_role_request.requested_at,
        justification: user.privileged_role_request.justification,
        revision: user.revision
      }))
  };
}

export function updateIdentityAccess(store, userId, payload, actor) {
  requireGlobalPermission(actor, "role.assign");
  ensureAuthorizationState(store);
  const user = requireUser(store, userId);
  assertRevision(user, payload.expected_revision, "identity");
  if (payload.role_ids !== undefined && !Array.isArray(payload.role_ids)) {
    throw authorizationError(400, "identity_roles_invalid", "Role assignments must be an array.");
  }
  const nextRoleIds = payload.role_ids === undefined
    ? [...user.role_ids]
    : [...new Set(payload.role_ids.map((roleId) => normalizeText(roleId)).filter(Boolean))];
  if (!nextRoleIds.length) throw authorizationError(400, "identity_role_required", "At least one role is required.");
  const knownRoleIds = new Set(store.roles.map((role) => role.id));
  if (nextRoleIds.some((roleId) => !knownRoleIds.has(roleId))) {
    throw authorizationError(400, "identity_role_unknown", "Every assigned role must exist.");
  }
  const nextStatus = payload.status === undefined ? user.status : normalizeText(payload.status);
  if (!["active", "suspended"].includes(nextStatus)) {
    throw authorizationError(400, "identity_status_invalid", "Identity status must be active or suspended.");
  }
  if (user.id === actor.id && nextStatus !== "active") {
    throw authorizationError(409, "self_suspension_forbidden", "The active identity cannot suspend itself.");
  }
  const currentRoleIds = new Set(user.role_ids);
  const privilegedAdditions = nextRoleIds.filter((roleId) =>
    PRIVILEGED_ROLE_IDS.includes(roleId) && !currentRoleIds.has(roleId));
  const effectiveRoleIds = nextRoleIds.filter((roleId) => !privilegedAdditions.includes(roleId));
  if (!effectiveRoleIds.length) {
    throw authorizationError(400, "identity_effective_role_required", "At least one non-pending role must remain assigned.");
  }
  const privilegedJustification = privilegedAdditions.length
    ? requireJustification(payload.justification, "privileged_role_justification_required")
    : "";
  assertProspectiveActiveAdministratorRemains(store, user.id, effectiveRoleIds, nextStatus);
  const before = publicUser(user);
  user.role_ids = effectiveRoleIds;
  user.status = nextStatus;
  if (privilegedAdditions.length) {
    user.privileged_role_request = {
      status: "pending",
      role_ids: privilegedAdditions,
      requested_by: actor.id,
      requested_at: nowIso(),
      justification: privilegedJustification,
      decided_by: null,
      decided_at: null,
      decision_justification: null
    };
  } else if (user.privileged_role_request?.status === "pending") {
    user.privileged_role_request = {
      ...user.privileged_role_request,
      status: "cancelled",
      decided_by: actor.id,
      decided_at: nowIso(),
      decision_justification: "Demande retirée lors de la mise à jour de l’identité."
    };
  }
  touchRevision(user);
  appendAudit(store, "identity.access_updated", { type: "identity", id: user.id }, actor.id, {
    before,
    after: publicUser(user)
  });
  if (user.privileged_role_request?.status === "pending") {
    appendAudit(store, "privileged_role.requested", { type: "identity", id: user.id }, actor.id, {
      metadata: { role_ids: [...user.privileged_role_request.role_ids] }
    });
  }
  return publicUser(user);
}

export function decidePrivilegedRoleRequest(store, userId, payload, actor) {
  requireGlobalPermission(actor, "access.approve");
  ensureAuthorizationState(store);
  const user = requireUser(store, userId);
  assertRevision(user, payload.expected_revision, "identity");
  const request = user.privileged_role_request;
  if (!request || request.status !== "pending") {
    throw authorizationError(409, "privileged_role_request_not_pending", "No privileged-role request is awaiting a decision.");
  }
  if (request.requested_by === actor.id) {
    throw authorizationError(409, "dual_control_required", "A different authorized identity must decide this request.");
  }
  const decision = normalizeText(payload.decision);
  if (!["approve", "reject"].includes(decision)) {
    throw authorizationError(400, "privileged_role_decision_invalid", "Decision must be approve or reject.");
  }
  const justification = requireJustification(payload.justification, "privileged_role_decision_justification_required");
  const before = publicUser(user);
  request.status = decision === "approve" ? "approved" : "rejected";
  request.decided_by = actor.id;
  request.decided_at = nowIso();
  request.decision_justification = justification;
  if (decision === "approve") user.role_ids = [...new Set([...user.role_ids, ...request.role_ids])];
  touchRevision(user);
  appendAudit(store, `privileged_role.${request.status}`, { type: "identity", id: user.id }, actor.id, {
    before,
    after: publicUser(user),
    metadata: { role_ids: [...request.role_ids] }
  });
  return publicUser(user);
}

export function upsertCollectionGrant(store, userId, collectionId, payload, actor) {
  requireGlobalPermission(actor, "collection.manage");
  ensureAuthorizationState(store);
  requireUser(store, userId);
  requireCollection(store, collectionId);
  const accessLevel = normalizeText(payload.access_level);
  if (!Object.hasOwn(ACCESS_LEVELS, accessLevel)) {
    throw authorizationError(400, "access_level_invalid", "Access level must be viewer, contributor, or manager.");
  }
  let grantItem = store.collectionGrants.find((candidate) =>
    candidate.user_id === userId && candidate.collection_id === collectionId);
  if (grantItem) assertRevision(grantItem, payload.expected_revision, "collection grant");
  const contentRequested = Boolean(payload.request_content_export);
  const requestJustification = contentRequested && !grantItem?.content_export
    ? requireJustification(payload.justification, "content_export_request_justification_required")
    : "";
  const before = grantItem ? publicGrant(grantItem) : null;
  if (!grantItem) {
    grantItem = grant(makeId("grant"), userId, collectionId, accessLevel, false);
    store.collectionGrants.push(grantItem);
  }
  grantItem.status = "active";
  grantItem.access_level = accessLevel;
  if (!contentRequested) {
    grantItem.content_export = false;
    if (grantItem.content_export_request?.status === "pending") {
      grantItem.content_export_request = {
        ...grantItem.content_export_request,
        status: "cancelled",
        decided_by: actor.id,
        decided_at: nowIso(),
        decision_justification: "Demande retirée lors de la mise à jour de l’habilitation."
      };
    }
  } else if (!grantItem.content_export) {
    grantItem.content_export_request = {
      status: "pending",
      requested_by: actor.id,
      requested_at: nowIso(),
      justification: requestJustification,
      decided_by: null,
      decided_at: null,
      decision_justification: null
    };
  }
  grantItem.permissions = permissionsForGrant(grantItem.access_level, grantItem.content_export);
  touchRevision(grantItem);
  appendAudit(store, "collection_grant.updated", { type: "collection_grant", id: grantItem.id }, actor.id, {
    before,
    after: publicGrant(grantItem),
    metadata: { collection_id: collectionId, user_id: userId }
  });
  if (grantItem.content_export_request?.status === "pending") {
    appendAudit(store, "content_export.requested", { type: "collection_grant", id: grantItem.id }, actor.id, {
      metadata: { collection_id: collectionId, user_id: userId }
    });
  }
  return publicGrant(grantItem);
}

export function decideContentExportRequest(store, grantId, payload, actor) {
  requireGlobalPermission(actor, "audit.content_export.approve");
  ensureAuthorizationState(store);
  const grantItem = requireGrant(store, grantId);
  assertRevision(grantItem, payload.expected_revision, "collection grant");
  const request = grantItem.content_export_request;
  if (!request || request.status !== "pending") {
    throw authorizationError(409, "content_export_request_not_pending", "No content-export request is awaiting a decision.");
  }
  if (request.requested_by === actor.id) {
    throw authorizationError(409, "dual_control_required", "A different authorized identity must decide this request.");
  }
  requireCollectionPermission(actor, grantItem.collection_id, "audit.metadata");
  const decision = normalizeText(payload.decision);
  if (!["approve", "reject"].includes(decision)) {
    throw authorizationError(400, "content_export_decision_invalid", "Decision must be approve or reject.");
  }
  const justification = requireJustification(payload.justification, "content_export_decision_justification_required");
  const before = publicGrant(grantItem);
  request.status = decision === "approve" ? "approved" : "rejected";
  request.decided_by = actor.id;
  request.decided_at = nowIso();
  request.decision_justification = justification;
  grantItem.content_export = decision === "approve";
  grantItem.permissions = permissionsForGrant(grantItem.access_level, grantItem.content_export);
  touchRevision(grantItem);
  appendAudit(store, `content_export.${request.status}`, { type: "collection_grant", id: grantItem.id }, actor.id, {
    before,
    after: publicGrant(grantItem),
    metadata: { collection_id: grantItem.collection_id, user_id: grantItem.user_id }
  });
  return publicGrant(grantItem);
}

export function revokeCollectionGrant(store, grantId, payload, actor) {
  requireGlobalPermission(actor, "collection.manage");
  ensureAuthorizationState(store);
  const grantItem = requireGrant(store, grantId);
  assertRevision(grantItem, payload.expected_revision, "collection grant");
  const justification = requireJustification(payload.justification, "grant_revocation_justification_required");
  const before = publicGrant(grantItem);
  grantItem.status = "revoked";
  grantItem.content_export = false;
  grantItem.permissions = [];
  if (grantItem.content_export_request?.status === "pending") {
    grantItem.content_export_request = {
      ...grantItem.content_export_request,
      status: "cancelled",
      decided_by: actor.id,
      decided_at: nowIso(),
      decision_justification: justification
    };
  }
  touchRevision(grantItem);
  appendAudit(store, "collection_grant.revoked", { type: "collection_grant", id: grantItem.id }, actor.id, {
    before,
    after: publicGrant(grantItem),
    metadata: { justification, collection_id: grantItem.collection_id, user_id: grantItem.user_id }
  });
  return publicGrant(grantItem);
}

function grant(id, userId, collectionId, accessLevel, contentExport) {
  return {
    id,
    user_id: userId,
    collection_id: collectionId,
    access_level: accessLevel,
    permissions: permissionsForGrant(accessLevel, contentExport),
    content_export: contentExport,
    content_export_request: null,
    status: "active",
    revision: 1,
    granted_at: "2026-08-29T00:00:00.000Z",
    updated_at: nowIso()
  };
}

function permissionsForGrant(accessLevel, contentExport) {
  const permissions = [...(ACCESS_LEVELS[accessLevel] ?? [])];
  if (contentExport) permissions.push("audit.content_export");
  return [...new Set(permissions)].sort();
}

function normalizeUserRecord(user) {
  return {
    ...user,
    role_ids: Array.isArray(user.role_ids) ? [...new Set(user.role_ids)] : [],
    privileged_role_request: user.privileged_role_request
      ? { ...user.privileged_role_request, role_ids: [...new Set(user.privileged_role_request.role_ids ?? [])] }
      : null,
    revision: Number.isInteger(user.revision) && user.revision > 0 ? user.revision : 1,
    updated_at: user.updated_at ?? nowIso()
  };
}

function normalizeGrantRecord(grantItem) {
  const accessLevel = Object.hasOwn(ACCESS_LEVELS, grantItem.access_level) ? grantItem.access_level : "viewer";
  const contentExport = Boolean(grantItem.content_export) && grantItem.status !== "revoked";
  return {
    ...grantItem,
    access_level: accessLevel,
    content_export: contentExport,
    content_export_request: grantItem.content_export_request ?? null,
    permissions: grantItem.status === "revoked" ? [] : permissionsForGrant(accessLevel, contentExport),
    status: grantItem.status === "revoked" ? "revoked" : "active",
    revision: Number.isInteger(grantItem.revision) && grantItem.revision > 0 ? grantItem.revision : 1,
    updated_at: grantItem.updated_at ?? nowIso()
  };
}

function mergeSystemRoles(defaults, current) {
  const currentItems = Array.isArray(current) ? structuredClone(current) : [];
  const byId = new Map(currentItems.map((item) => [item.id, item]));
  const systemRoles = defaults.map((defaultRole) => ({ ...(byId.get(defaultRole.id) ?? {}), ...structuredClone(defaultRole) }));
  const defaultIds = new Set(defaults.map((role) => role.id));
  return [...systemRoles, ...currentItems.filter((role) => !defaultIds.has(role.id))];
}

function requireUser(store, userId) {
  const user = store.users.find((candidate) => candidate.id === userId);
  if (!user) throw authorizationError(404, "identity_not_found", "The requested identity does not exist.");
  return user;
}

function requireCollection(store, collectionId) {
  const collection = store.collections.find((candidate) => candidate.id === collectionId);
  if (!collection) throw authorizationError(404, "collection_not_found", "The requested collection does not exist.");
  return collection;
}

function requireGrant(store, grantId) {
  const grantItem = store.collectionGrants.find((candidate) => candidate.id === grantId);
  if (!grantItem) throw authorizationError(404, "collection_grant_not_found", "The requested collection grant does not exist.");
  return grantItem;
}

function assertRevision(record, expectedRevision, label) {
  if (!Number.isInteger(expectedRevision)) {
    throw authorizationError(409, "revision_required", `The current ${label} revision is required.`);
  }
  if (record.revision !== expectedRevision) {
    throw authorizationError(409, "revision_conflict", `The ${label} changed before this request was applied.`);
  }
}

function touchRevision(record) {
  record.revision = (record.revision ?? 0) + 1;
  record.updated_at = nowIso();
}

function requireJustification(value, code) {
  const justification = normalizeText(value);
  if (justification.length < 12) {
    throw authorizationError(400, code, "A justification of at least 12 characters is required.");
  }
  return justification;
}

function assertProspectiveActiveAdministratorRemains(store, targetUserId, nextRoleIds, nextStatus) {
  const activeAdministratorCount = store.users.filter((user) => {
    const status = user.id === targetUserId ? nextStatus : user.status;
    const roleIds = user.id === targetUserId ? nextRoleIds : user.role_ids;
    return status === "active" && roleIds.includes("role_platform_admin");
  }).length;
  if (activeAdministratorCount === 0) {
    throw authorizationError(409, "last_platform_admin_required", "At least one active platform administrator must remain.");
  }
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    display_name: user.display_name,
    status: user.status,
    identity_provider: user.identity_provider,
    idp_subject: user.idp_subject,
    role_ids: [...user.role_ids],
    privileged_role_request: user.privileged_role_request
      ? { ...user.privileged_role_request, role_ids: [...user.privileged_role_request.role_ids] }
      : null,
    revision: user.revision,
    updated_at: user.updated_at
  };
}

function publicGrant(grantItem) {
  return {
    ...grantItem,
    permissions: [...grantItem.permissions],
    content_export_request: grantItem.content_export_request ? { ...grantItem.content_export_request } : null
  };
}

function mergeById(defaults, current, enrichExisting = false) {
  const currentItems = Array.isArray(current) ? structuredClone(current) : [];
  const byId = new Map(currentItems.map((item) => [item.id, item]));
  for (const defaultItem of defaults) {
    if (!byId.has(defaultItem.id)) {
      byId.set(defaultItem.id, defaultItem);
      continue;
    }
    if (enrichExisting) byId.set(defaultItem.id, { ...defaultItem, ...byId.get(defaultItem.id) });
  }
  return [...byId.values()];
}

function legacyRoleIds(store, legacyRole) {
  if (!legacyRole) return [];
  const role = store.roles.find((candidate) => candidate.name === legacyRole);
  return role ? [role.id] : [];
}

function authorizationError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}
