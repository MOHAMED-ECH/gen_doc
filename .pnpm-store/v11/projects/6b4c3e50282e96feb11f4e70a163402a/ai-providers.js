import { appendAudit } from "./audit.js";
import { makeId, nowIso, sha256 } from "./domain.js";

export const AI_RUNTIME_MODES = ["offline_strict", "local_preferred", "external_allowed"];

export function listAiProviders(store) {
  return [...store.aiProviders.values()].map(sanitizeProvider);
}

export function getAiRuntime(store) {
  return {
    ...store.aiRuntime,
    external_provider_count: [...store.aiProviders.values()].filter(
      (provider) => provider.kind === "cloud" && provider.enabled
    ).length
  };
}

export function updateAiRuntime(store, payload, actor = "demo.user") {
  const mode = payload.mode;
  if (!AI_RUNTIME_MODES.includes(mode)) {
    throw domainError(400, "invalid_ai_runtime_mode", "Unknown AI runtime mode.");
  }

  const before = { ...store.aiRuntime };
  store.aiRuntime = {
    ...store.aiRuntime,
    mode,
    network_egress: mode === "offline_strict" ? "blocked" : "policy_controlled",
    require_job_confirmation: mode !== "offline_strict",
    updated_at: nowIso()
  };

  if (mode === "offline_strict") {
    for (const provider of store.aiProviders.values()) {
      if (provider.kind === "cloud") {
        provider.enabled = false;
        provider.status = provider.configured ? "configured" : "not_configured";
        provider.updated_at = nowIso();
      }
    }
  }

  appendAudit(store, "ai_runtime.updated", { type: "ai_runtime", id: "default" }, actor, {
    before,
    after: { ...store.aiRuntime }
  });
  return getAiRuntime(store);
}

export function configureAiProvider(store, providerId, payload, actor = "demo.user") {
  const provider = getProvider(store, providerId);
  const before = sanitizeProvider(provider);

  if (payload.endpoint !== undefined) {
    provider.endpoint = validateEndpoint(payload.endpoint, provider.kind);
  }
  if (payload.default_model !== undefined) {
    provider.default_model = cleanValue(payload.default_model, 120);
  }
  if (Array.isArray(payload.capabilities)) {
    provider.capabilities = [...new Set(payload.capabilities.map((item) => cleanValue(item, 40)).filter(Boolean))];
  }

  if (payload.api_key) {
    if (provider.kind !== "cloud") {
      throw domainError(400, "provider_secret_not_required", "This local provider does not use a cloud API key.");
    }
    const secret = String(payload.api_key).trim();
    if (secret.length < 8) {
      throw domainError(400, "provider_secret_invalid", "The API key is too short.");
    }
    if (provider.secret_ref) store.secretVault.delete(provider.secret_ref);
    provider.secret_ref = `vault:ai-provider:${provider.id}:${makeId("secret")}`;
    store.secretVault.set(provider.secret_ref, secret);
    provider.secret_fingerprint = `${sha256(secret).slice(7, 15)}...${secret.slice(-4)}`;
    provider.secret_updated_at = nowIso();
  }

  provider.configured = provider.kind === "local" || Boolean(provider.secret_ref);
  provider.status = provider.configured ? "configured" : "not_configured";
  provider.last_error = null;
  provider.updated_at = nowIso();

  appendAudit(store, "ai_provider.configured", { type: "ai_provider", id: provider.id }, actor, {
    before,
    after: sanitizeProvider(provider),
    metadata: { secret_rotated: Boolean(payload.api_key) }
  });
  return sanitizeProvider(provider);
}

export function setAiProviderEnabled(store, providerId, enabled, actor = "demo.user") {
  const provider = getProvider(store, providerId);
  if (enabled && !provider.configured) {
    throw domainError(409, "provider_not_configured", "Configure the provider before enabling it.");
  }
  if (enabled && provider.kind === "cloud" && store.aiRuntime.mode === "offline_strict") {
    throw domainError(409, "offline_mode_blocks_cloud", "Offline strict mode blocks cloud providers.");
  }

  const before = sanitizeProvider(provider);
  provider.enabled = Boolean(enabled);
  provider.status = provider.enabled ? "ready" : provider.configured ? "configured" : "not_configured";
  provider.updated_at = nowIso();
  appendAudit(store, provider.enabled ? "ai_provider.enabled" : "ai_provider.disabled", {
    type: "ai_provider",
    id: provider.id
  }, actor, { before, after: sanitizeProvider(provider) });
  return sanitizeProvider(provider);
}

export function validateAiProvider(store, providerId) {
  const provider = getProvider(store, providerId);
  if (!provider.configured) {
    throw domainError(409, "provider_not_configured", "Configure the provider before testing it.");
  }
  if (provider.kind === "cloud" && store.aiRuntime.mode === "offline_strict") {
    return {
      provider_id: provider.id,
      status: "blocked",
      network_call_performed: false,
      reason: "offline_strict"
    };
  }
  return {
    provider_id: provider.id,
    status: "configuration_valid",
    network_call_performed: false,
    reason: "prototype_safe_check",
    checked_at: nowIso()
  };
}

export function resolveAiRoute(store, capability) {
  const preferred = [...store.aiProviders.values()].find(
    (provider) => provider.enabled && provider.capabilities.includes(capability) && provider.kind === "local"
  );
  const cloud = [...store.aiProviders.values()].find(
    (provider) => provider.enabled && provider.capabilities.includes(capability) && provider.kind === "cloud"
  );
  const selected = preferred ?? (store.aiRuntime.mode === "external_allowed" ? cloud : null);
  return {
    capability,
    runtime_mode: store.aiRuntime.mode,
    provider_id: selected?.id ?? null,
    provider_kind: selected?.kind ?? null,
    external_call_allowed: selected?.kind === "cloud",
    fallback_allowed: store.aiRuntime.mode !== "offline_strict"
  };
}

function sanitizeProvider(provider) {
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    enabled: provider.enabled,
    configured: provider.configured,
    status: provider.status,
    endpoint: provider.endpoint,
    default_model: provider.default_model,
    capabilities: provider.capabilities,
    secret_configured: Boolean(provider.secret_ref),
    secret_fingerprint: provider.secret_fingerprint ?? null,
    secret_updated_at: provider.secret_updated_at ?? null,
    last_error: provider.last_error ?? null,
    updated_at: provider.updated_at
  };
}

function getProvider(store, providerId) {
  const provider = store.aiProviders.get(providerId);
  if (!provider) throw domainError(404, "ai_provider_not_found", "AI provider not found.");
  return provider;
}

function validateEndpoint(value, kind) {
  let endpoint;
  try {
    endpoint = new URL(String(value));
  } catch {
    throw domainError(400, "provider_endpoint_invalid", "The provider endpoint is invalid.");
  }
  if (kind === "cloud" && endpoint.protocol !== "https:") {
    throw domainError(400, "provider_endpoint_insecure", "Cloud provider endpoints must use HTTPS.");
  }
  if (!['http:', 'https:'].includes(endpoint.protocol)) {
    throw domainError(400, "provider_endpoint_invalid", "Only HTTP(S) provider endpoints are supported.");
  }
  endpoint.username = "";
  endpoint.password = "";
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint.toString().replace(/\/$/, "");
}

function cleanValue(value, maxLength) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function domainError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}
