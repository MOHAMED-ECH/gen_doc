import test from "node:test";
import assert from "node:assert/strict";
import {
  configureAiProvider,
  getAiRuntime,
  listAiProviders,
  setAiProviderEnabled,
  updateAiRuntime,
  validateAiProvider
} from "../ai-providers.js";
import { createStore } from "../store.js";

test("runtime starts offline with every cloud provider disabled", () => {
  const store = createStore();
  const runtime = getAiRuntime(store);
  const cloudProviders = listAiProviders(store).filter((provider) => provider.kind === "cloud");

  assert.equal(runtime.mode, "offline_strict");
  assert.equal(runtime.network_egress, "blocked");
  assert.ok(cloudProviders.every((provider) => provider.enabled === false));
});

test("provider API key is stored in the vault and never returned", () => {
  const store = createStore();
  const secret = "sk-prototype-secret-value";
  const provider = configureAiProvider(store, "openai", {
    api_key: secret,
    default_model: "approved-model"
  });

  assert.equal(provider.secret_configured, true);
  assert.equal(store.secretVault.size, 1);
  assert.equal(JSON.stringify(provider).includes(secret), false);
  assert.equal(JSON.stringify(listAiProviders(store)).includes(secret), false);
  assert.equal(JSON.stringify(store.auditEvents).includes(secret), false);
});

test("offline mode blocks cloud activation and cloud validation", () => {
  const store = createStore();
  configureAiProvider(store, "gemini", { api_key: "gemini-secret-key" });

  assert.throws(
    () => setAiProviderEnabled(store, "gemini", true),
    (error) => error.code === "offline_mode_blocks_cloud"
  );
  assert.equal(validateAiProvider(store, "gemini").status, "blocked");
});

test("returning to offline mode disables enabled cloud providers", () => {
  const store = createStore();
  configureAiProvider(store, "openai", { api_key: "openai-secret-key" });
  updateAiRuntime(store, { mode: "external_allowed" });
  setAiProviderEnabled(store, "openai", true);
  assert.equal(store.aiProviders.get("openai").enabled, true);

  updateAiRuntime(store, { mode: "offline_strict" });

  assert.equal(store.aiProviders.get("openai").enabled, false);
  assert.equal(getAiRuntime(store).external_provider_count, 0);
});

test("cloud endpoints must use HTTPS", () => {
  const store = createStore();
  assert.throws(
    () => configureAiProvider(store, "openai", { endpoint: "http://example.test/v1", api_key: "openai-secret-key" }),
    (error) => error.code === "provider_endpoint_insecure"
  );
});
