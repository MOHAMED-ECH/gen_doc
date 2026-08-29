import { makeId, nowIso } from "./domain.js";

export function appendAudit(store, action, subject, actor = "demo.user", details = {}) {
  const event = {
    id: makeId("evt"),
    action,
    subject,
    actor,
    at: nowIso(),
    trace_id: details.trace_id ?? makeId("trace"),
    before: details.before ?? null,
    after: details.after ?? null,
    metadata: details.metadata ?? {}
  };
  store.auditEvents.unshift(event);
  return event;
}
