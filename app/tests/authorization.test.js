import test from "node:test";
import assert from "node:assert/strict";
import {
  authenticateRequest,
  buildActor,
  collectionIdsForPermission,
  decideContentExportRequest,
  decidePrivilegedRoleRequest,
  requireCollectionPermission,
  requireGlobalPermission,
  revokeCollectionGrant,
  updateIdentityAccess,
  upsertCollectionGrant
} from "../authorization.js";
import { createStore } from "../store.js";

test("platform administration never grants implicit document access", () => {
  const store = createStore();
  const user = {
    id: "user_admin_without_grant",
    email: "admin-without-grant@example.local",
    display_name: "Administrateur sans habilitation",
    status: "active",
    identity_provider: "local",
    idp_subject: "local:user_admin_without_grant",
    role_ids: ["role_platform_admin"]
  };
  store.users.push(user);
  const actor = buildActor(store, user);

  requireGlobalPermission(actor, "identity.read");
  assert.throws(
    () => requireCollectionPermission(actor, "col_policy", "document.read"),
    (error) => error.code === "collection_access_denied" && error.status === 403
  );
});

test("operations contributor cannot cross into the policy collection", () => {
  const store = createStore();
  const actor = authenticateRequest(store, { "x-dossier-user": "user_ops" });

  requireCollectionPermission(actor, "col_ops", "document.ingest");
  assert.deepEqual(collectionIdsForPermission(actor, "document.read"), ["col_ops"]);
  assert.throws(
    () => requireCollectionPermission(actor, "col_policy", "document.read"),
    (error) => error.code === "collection_access_denied"
  );
});

test("auditor has export authority but no implicit content-export grant", () => {
  const store = createStore();
  const actor = authenticateRequest(store, { "x-dossier-user": "user_auditor" });

  requireGlobalPermission(actor, "audit.export");
  requireCollectionPermission(actor, "col_policy", "audit.metadata");
  assert.throws(
    () => requireCollectionPermission(actor, "col_policy", "audit.content_export"),
    (error) => error.code === "collection_access_denied"
  );
});

test("suspended and unknown identities are rejected", () => {
  const store = createStore();
  assert.throws(
    () => authenticateRequest(store, { "x-dossier-user": "user_suspended" }),
    (error) => error.code === "identity_inactive" && error.status === 403
  );
  assert.throws(
    () => authenticateRequest(store, { "x-dossier-user": "missing" }),
    (error) => error.code === "identity_unknown" && error.status === 401
  );
});

test("required authentication mode rejects requests without identity headers", () => {
  const store = createStore();
  assert.throws(
    () => authenticateRequest(store, {}, { mode: "required" }),
    (error) => error.code === "authentication_required" && error.status === 401
  );
});

test("identity mutations preserve an active platform administrator and reject stale revisions", () => {
  const store = createStore();
  const actor = authenticateRequest(store, { "x-dossier-user": "user_demo" });
  const current = store.users.find((user) => user.id === "user_demo");

  assert.throws(
    () => updateIdentityAccess(store, current.id, {
      expected_revision: current.revision,
      role_ids: ["role_auditor"],
      status: "active"
    }, actor),
    (error) => error.code === "last_platform_admin_required" && error.status === 409
  );
  assert.deepEqual(current.role_ids, ["role_platform_admin", "role_auditor"]);
  assert.throws(
    () => updateIdentityAccess(store, current.id, {
      expected_revision: current.revision,
      status: "suspended"
    }, actor),
    (error) => error.code === "self_suspension_forbidden" && error.status === 409
  );
});

test("content export requires a motivated request and a different approver", () => {
  const store = createStore();
  const requester = authenticateRequest(store, { "x-dossier-user": "user_demo" });
  const existing = store.collectionGrants.find((grantItem) => grantItem.id === "grant_auditor_policy");
  const pending = upsertCollectionGrant(store, "user_auditor", "col_policy", {
    expected_revision: existing.revision,
    access_level: "viewer",
    request_content_export: true,
    justification: "Accès requis pour le contrôle annuel des dossiers scellés."
  }, requester);

  assert.equal(pending.content_export, false);
  assert.equal(pending.content_export_request.status, "pending");
  assert.equal(pending.permissions.includes("audit.content_export"), false);
  assert.throws(
    () => decideContentExportRequest(store, pending.id, {
      expected_revision: pending.revision,
      decision: "approve",
      justification: "Validation indépendante de la mission annuelle."
    }, requester),
    (error) => error.code === "dual_control_required" && error.status === 409
  );

  const approver = authenticateRequest(store, { "x-dossier-user": "user_auditor" });
  const approved = decideContentExportRequest(store, pending.id, {
    expected_revision: pending.revision,
    decision: "approve",
    justification: "Validation indépendante de la mission annuelle."
  }, approver);
  assert.equal(approved.content_export, true);
  assert.equal(approved.content_export_request.status, "approved");
  assert.equal(approved.permissions.includes("audit.content_export"), true);
  assert.equal(store.auditEvents[0].action, "content_export.approved");
});

test("collection grant revocation removes content access immediately", () => {
  const store = createStore();
  const actor = authenticateRequest(store, { "x-dossier-user": "user_demo" });
  const existing = store.collectionGrants.find((grantItem) => grantItem.id === "grant_demo_policy");
  const revoked = revokeCollectionGrant(store, existing.id, {
    expected_revision: existing.revision,
    justification: "Fin de la mission et retrait immédiat des habilitations."
  }, actor);

  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.content_export, false);
  assert.deepEqual(revoked.permissions, []);
  assert.throws(
    () => upsertCollectionGrant(store, "user_demo", "col_policy", {
      expected_revision: existing.revision,
      access_level: "manager",
      request_content_export: false
    }, actor),
    (error) => error.code === "revision_conflict" && error.status === 409
  );
});

test("privileged roles remain inactive until a different approver decides", () => {
  const store = createStore();
  const requester = authenticateRequest(store, { "x-dossier-user": "user_demo" });
  const target = store.users.find((user) => user.id === "user_ops");
  const pending = updateIdentityAccess(store, target.id, {
    expected_revision: target.revision,
    role_ids: ["role_contributor", "role_platform_admin"],
    status: "active",
    justification: "Responsabilité temporaire de continuité de la plateforme documentaire."
  }, requester);

  assert.deepEqual(pending.role_ids, ["role_contributor"]);
  assert.equal(pending.privileged_role_request.status, "pending");
  assert.deepEqual(pending.privileged_role_request.role_ids, ["role_platform_admin"]);
  assert.throws(
    () => decidePrivilegedRoleRequest(store, target.id, {
      expected_revision: pending.revision,
      decision: "approve",
      justification: "Validation de la délégation temporaire et de son périmètre."
    }, requester),
    (error) => error.code === "dual_control_required"
  );

  const approver = authenticateRequest(store, { "x-dossier-user": "user_auditor" });
  const approved = decidePrivilegedRoleRequest(store, target.id, {
    expected_revision: pending.revision,
    decision: "approve",
    justification: "Validation de la délégation temporaire et de son périmètre."
  }, approver);
  assert.equal(approved.privileged_role_request.status, "approved");
  assert.equal(approved.role_ids.includes("role_platform_admin"), true);
});
