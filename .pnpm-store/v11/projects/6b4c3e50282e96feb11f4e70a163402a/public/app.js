const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_BATCH_BYTES = 14 * 1024 * 1024;

const state = {
  collections: [],
  documents: [],
  batches: [],
  dashboard: null,
  selectedFiles: [],
  currentBatch: null,
  runtime: null,
  providers: [],
  settings: null,
  storage: null,
  extractionRuntime: null,
  auditEvents: [],
  auditPackages: [],
  session: null,
  access: null
};

const viewTitles = {
  ingest: "Nouveau lot",
  library: "Bibliothèque",
  question: "Poser une question",
  generation: "Générer un document",
  quality: "Centre qualité",
  admin: "Administration"
};

const runtimeLabels = {
  offline_strict: ["Hors ligne strict", "Sortie réseau bloquée", "wifi-off"],
  local_preferred: ["Local prioritaire", "Cloud sous contrôle", "hard-drive"],
  external_allowed: ["Cloud autorisé", "Confirmation par traitement", "cloud"]
};

const statusLabels = {
  ready: "Prêt",
  needs_review: "À revoir",
  processing: "Traitement",
  received: "Reçu",
  configured: "Configuré",
  not_configured: "Non configuré",
  available: "Disponible",
  valid: "Valide",
  invalid: "Altéré",
  revoked: "Révoqué",
  expired: "Expiré"
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

boot();

async function boot() {
  wireNavigation();
  wireIngestion();
  wireQuestion();
  wireGeneration();
  wireLibrary();
  wireAdmin();
  wireDrawer();
  renderIcons();

  try {
    await refreshAll();
    const health = await api("/api/v1/health");
    if (health.status === "ok") {
      $("#health").classList.add("online");
      $("#health span:last-child").textContent = "API connectée";
    }
  } catch (error) {
    showToast(error.message, "error");
    $("#health span:last-child").textContent = "API indisponible";
    $("#health .health-dot").style.background = "var(--red)";
  }
}

function wireNavigation() {
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => showView(button.dataset.view)));
  $$('[data-go-view]').forEach((button) => button.addEventListener("click", () => showView(button.dataset.goView)));
}

function showView(view) {
  $$(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  $$(".view").forEach((section) => section.classList.toggle("active", section.id === `view-${view}`));
  $("#view-title").textContent = viewTitles[view];
  if (view === "admin") loadAdmin();
  if (view === "quality") renderQuality();
  if (view === "library") refreshLibrary();
  window.scrollTo({ top: 0, behavior: "smooth" });
  renderIcons();
}

function wireIngestion() {
  const input = $("#file-input");
  const dropzone = $("#dropzone");
  input.addEventListener("change", () => addFiles([...input.files]));
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("dragging");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragging"));
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragging");
    addFiles([...event.dataTransfer.files]);
  });
  $("#selected-files").addEventListener("click", (event) => {
    const removeButton = event.target.closest("[data-remove-file]");
    if (!removeButton) return;
    state.selectedFiles.splice(Number(removeButton.dataset.removeFile), 1);
    renderSelectedFiles();
  });
  $("#analyze").addEventListener("click", analyzeBatch);
}

function addFiles(files) {
  const known = new Set(state.selectedFiles.map(fileKey));
  for (const file of files) {
    if (known.has(fileKey(file))) continue;
    if (file.size > MAX_FILE_BYTES) {
      showToast(`${file.name} dépasse la limite actuelle de 12 Mo.`, "error");
      continue;
    }
    state.selectedFiles.push(file);
    known.add(fileKey(file));
  }
  const total = state.selectedFiles.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_BATCH_BYTES) {
    state.selectedFiles = state.selectedFiles.filter((file, index, list) => {
      const before = list.slice(0, index + 1).reduce((sum, current) => sum + current.size, 0);
      return before <= MAX_BATCH_BYTES;
    });
    showToast("Le lot dépasse la limite actuelle de 14 Mo.", "error");
  }
  renderSelectedFiles();
}

function renderSelectedFiles() {
  const container = $("#selected-files");
  if (!state.selectedFiles.length) {
    container.innerHTML = '<div class="compact-empty">Aucun fichier sélectionné</div>';
  } else {
    container.innerHTML = state.selectedFiles.map((file, index) => {
      const media = isMedia(file.name);
      return `
        <div class="selected-file">
          <span class="file-icon ${media ? "media" : ""}"><i data-lucide="${fileIcon(file.name)}"></i></span>
          <div class="selected-file-info"><strong>${escapeHtml(file.name)}</strong><span>${escapeHtml(file.type || "Type inconnu")}</span></div>
          <span>${formatBytes(file.size)}</span>
          <button class="icon-button" data-remove-file="${index}" title="Retirer" aria-label="Retirer ${escapeHtml(file.name)}"><i data-lucide="x"></i></button>
        </div>`;
    }).join("");
  }
  const total = state.selectedFiles.reduce((sum, file) => sum + file.size, 0);
  $("#file-count").textContent = pluralize(state.selectedFiles.length, "fichier");
  $("#file-total").textContent = formatBytes(total);
  $("#analyze").disabled = !state.selectedFiles.length;
  renderIcons();
}

async function analyzeBatch() {
  if (!state.selectedFiles.length) return;
  setButtonBusy($("#analyze"), true, "Préparation");
  try {
    const batch = await api("/api/v1/batches", {
      method: "POST",
      headers: idempotentHeaders(),
      body: JSON.stringify({
        collection_id: $("#collection").value,
        confidentiality: $("#confidentiality").value
      })
    });

    const files = [];
    for (const file of state.selectedFiles) {
      files.push({
        name: file.name,
        size: file.size,
        mime_type: file.type || guessMime(file.name),
        last_modified: file.lastModified,
        content_base64: await fileToBase64(file)
      });
    }

    await api(`/api/v1/batches/${batch.id}/files`, {
      method: "POST",
      headers: idempotentHeaders(),
      body: JSON.stringify({ files })
    });
    state.currentBatch = await api(`/api/v1/batches/${batch.id}/start`, {
      method: "POST",
      headers: idempotentHeaders()
    });
    renderBatch();
    state.selectedFiles = [];
    $("#file-input").value = "";
    renderSelectedFiles();
    await refreshAll();
    showToast("Lot traité et indexé dans le corpus local.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy($("#analyze"), false, "Analyser le lot", "play");
    $("#analyze").disabled = state.selectedFiles.length === 0;
  }
}

function renderBatch() {
  const batch = state.currentBatch;
  if (!batch) return;
  $("#process-empty").hidden = true;
  $("#process-content").hidden = false;
  $("#batch-state").textContent = statusLabels[batch.status] ?? batch.status;
  $("#batch-state").classList.toggle("ready", batch.status === "ready");
  $("#batch-id").textContent = batch.id.split("_")[1]?.slice(0, 12).toUpperCase() ?? batch.id;
  $("#batch-summary").textContent = `${pluralize(batch.files.length, "fichier")} · ${pluralize(batch.counters.warnings, "alerte")}`;
  const progress = batch.events.at(-1)?.progress ?? 0;
  $("#batch-progress-value").textContent = `${progress}%`;
  $("#batch-progress-bar").style.width = `${progress}%`;
  $("#timeline").innerHTML = batch.events.map((event) => `
    <li>
      <span class="timeline-icon"><i data-lucide="check"></i></span>
      <div class="timeline-copy"><strong>${escapeHtml(event.message)}</strong><span>${event.progress}% · ${formatTime(event.at)}</span></div>
    </li>`).join("");
  renderIcons();
}

function wireLibrary() {
  $("#library-filter").addEventListener("input", renderDocuments);
  $("#library-type").addEventListener("change", renderDocuments);
  $("#library-status").addEventListener("change", renderDocuments);
  $("#refresh-library").addEventListener("click", refreshLibrary);
  $("#documents").addEventListener("click", (event) => {
    const row = event.target.closest("[data-document-id]");
    if (row) openDocument(row.dataset.documentId);
  });
}

async function refreshLibrary() {
  state.documents = await api("/api/v1/documents");
  renderDocuments();
  renderQuality();
}

function renderDocuments() {
  const term = $("#library-filter").value.trim().toLocaleLowerCase("fr");
  const type = $("#library-type").value;
  const status = $("#library-status").value;
  const documents = state.documents
    .filter((document) => !term || [document.display_name, document.type, document.language, document.classification].join(" ").toLocaleLowerCase("fr").includes(term))
    .filter((document) => !type || document.type === type)
    .filter((document) => !status || document.status === status)
    .sort((left, right) => String(right.imported_at).localeCompare(String(left.imported_at)));

  $("#documents").innerHTML = documents.map((document) => `
    <tr data-document-id="${document.id}" tabindex="0">
      <td><div class="document-cell"><span class="document-icon ${document.type === "media" ? "media" : ""}"><i data-lucide="${documentIcon(document)}"></i></span><div><strong>${escapeHtml(document.display_name)}</strong><span>${escapeHtml(document.version_id)}</span></div></div></td>
      <td>${escapeHtml(typeLabel(document.type))}</td>
      <td>${escapeHtml(document.language.toUpperCase())}</td>
      <td>${document.type === "media" ? pluralize(document.transcript?.length ?? 0, "segment") : pluralize(document.pages, "page")}</td>
      <td><div class="quality-cell"><span>${Math.round(document.quality * 100)}%</span><span class="quality-mini-track"><span style="width:${Math.round(document.quality * 100)}%"></span></span></div></td>
      <td><span class="status-badge ${document.status}">${statusLabels[document.status] ?? escapeHtml(document.status)}</span></td>
      <td><span class="classification-badge">${escapeHtml(document.classification)}</span></td>
      <td><button class="icon-button row-action" title="Ouvrir" aria-label="Ouvrir ${escapeHtml(document.display_name)}"><i data-lucide="chevron-right"></i></button></td>
    </tr>`).join("") || '<tr><td colspan="8"><div class="compact-empty">Aucun document ne correspond aux filtres</div></td></tr>';
  $("#document-count").textContent = pluralize(documents.length, "document");
  renderIcons();
}

function wireDrawer() {
  $("#close-drawer").addEventListener("click", closeDrawer);
  $("#drawer-backdrop").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeDrawer();
  });
}

async function openDocument(documentId) {
  try {
    const document = await api(`/api/v1/documents/${documentId}`);
    $("#drawer-title").textContent = document.display_name;
    const observations = [
      ...(document.stamps ?? []).map((stamp) => ({ icon: "stamp", title: stamp.text, detail: `Page ${stamp.page} · confiance ${Math.round(stamp.confidence * 100)}%`, status: statusLabels[stamp.review_status] ?? stamp.review_status })),
      ...(document.transcript ?? []).map((segment) => ({ icon: "audio-lines", title: segment.text, detail: `${formatDuration(segment.start_ms)}–${formatDuration(segment.end_ms)} · ${segment.speaker}`, status: `${Math.round(segment.confidence * 100)}%` })),
      ...(document.figures ?? []).map((figure) => ({ icon: "image", title: figure.caption || "Figure détectée", detail: formatLocator(figure.locator), status: "Détectée" })),
      ...(document.warnings ?? []).map((warning) => ({ icon: "triangle-alert", title: warning, detail: "Contrôle d’extraction", status: "À revoir" }))
    ].slice(0, 50);
    $("#drawer-body").innerHTML = `
      <div class="drawer-metadata">
        ${metadataItem("Type", typeLabel(document.type))}
        ${metadataItem("Statut", statusLabels[document.status] ?? document.status)}
        ${metadataItem("Qualité", `${Math.round(document.quality * 100)}%`)}
        ${metadataItem("Classification", document.classification)}
        ${metadataItem("Langue", document.language.toUpperCase())}
        ${metadataItem("Version", document.version_id)}
        ${metadataItem("Extraction", document.extraction?.engine?.backend || "Métadonnées")}
        ${metadataItem("Segments", document.extraction?.stats?.segments ?? document.segments?.length ?? 0)}
        ${metadataItem("Figures", document.figures?.length ?? 0)}
        ${metadataItem("Propriétaire", document.owner)}
        ${metadataItem("Import", formatDate(document.imported_at))}
      </div>
      <section class="drawer-section"><h3>Intégrité</h3>${metadataItem("SHA-256", document.source_hash)}${metadataItem("Objet local", document.source_object_key || "Métadonnées uniquement")}</section>
      <section class="drawer-section"><h3>Observations</h3>
        ${observations.map((item) => `<div class="observation"><i data-lucide="${item.icon}"></i><div><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.detail)}</span></div><span class="status-badge needs_review">${escapeHtml(item.status)}</span></div>`).join("") || '<div class="compact-empty">Aucune observation à revoir</div>'}
      </section>`;
    $("#drawer-backdrop").hidden = false;
    $("#document-drawer").classList.add("open");
    $("#document-drawer").setAttribute("aria-hidden", "false");
    renderIcons();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function closeDrawer() {
  $("#document-drawer").classList.remove("open");
  $("#document-drawer").setAttribute("aria-hidden", "true");
  window.setTimeout(() => { $("#drawer-backdrop").hidden = true; }, 180);
}

function wireQuestion() {
  $("#question-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    await askQuestion();
  });
}

async function askQuestion() {
  const question = $("#question-text").value.trim();
  if (!question) return;
  setButtonBusy($("#ask"), true, "", "loader-circle");
  $("#answer").innerHTML = '<div class="answer-content"><div class="loading-line"></div><div class="loading-line" style="width:78%;margin-top:12px"></div><div class="loading-line" style="width:62%;margin-top:12px"></div></div>';
  try {
    const result = await api("/api/v1/questions", {
      method: "POST",
      body: JSON.stringify({
        question,
        collection_ids: [$("#question-collection").value],
        mode: "strict_sources",
        expected_output: "synthetic"
      })
    });
    renderAnswer(result);
  } catch (error) {
    showToast(error.message, "error");
    $("#answer").innerHTML = `<div class="abstention-box"><i data-lucide="circle-alert"></i><span>${escapeHtml(error.message)}</span></div>`;
  } finally {
    setButtonBusy($("#ask"), false, "", "arrow-up");
    renderIcons();
  }
}

function renderAnswer(result) {
  const answered = result.status === "answered";
  $("#answer").innerHTML = `
    <div class="answer-content">
      <div class="question-label"><i data-lucide="circle-user-round"></i><span>${escapeHtml(result.question)}</span></div>
      ${answered
        ? `<p class="answer-copy">${escapeHtml(result.answer_markdown)}</p>`
        : `<div class="abstention-box"><i data-lucide="shield-alert"></i><span>${escapeHtml(result.answer_markdown)} ${escapeHtml(result.missing_information.join(" "))}</span></div>`}
      <div class="answer-meta">
        <span><i data-lucide="quote"></i>${pluralize(result.citations.length, "preuve")}</span>
        <span><i data-lucide="chart-no-axes-column-increasing"></i>Couverture ${Math.round(result.quality.claim_coverage * 100)}%</span>
        <span><i data-lucide="hard-drive"></i>${escapeHtml(result.execution?.engine ?? "local")}</span>
        <span><i data-lucide="wifi-off"></i>Aucun appel externe</span>
      </div>
    </div>`;
  $("#evidence-count").textContent = result.citations.length;
  $("#evidence-list").innerHTML = result.citations.map((citation, index) => `
    <button class="evidence-item" data-open-evidence="${citation.document_id}">
      <strong>Preuve ${index + 1}${citation.confidence !== null ? ` · ${Math.round(citation.confidence * 100)}%` : ""}</strong>
      <p>${escapeHtml(citation.quote)}</p>
      <span class="evidence-location"><span>${escapeHtml(citation.label)}</span><span>${escapeHtml(citation.extraction_method)} · Ouvrir →</span></span>
    </button>`).join("") || '<div class="compact-empty">Aucune preuve recevable</div>';
  $$("[data-open-evidence]").forEach((button) => button.addEventListener("click", () => openDocument(button.dataset.openEvidence)));
  renderIcons();
}

function wireGeneration() {
  $("#plan-gen").addEventListener("click", planGeneration);
}

async function planGeneration() {
  setButtonBusy($("#plan-gen"), true, "Construction");
  try {
    const project = await api("/api/v1/generation-projects", {
      method: "POST",
      body: JSON.stringify({
        title: $("#gen-title").value,
        objective: $("#gen-objective").value,
        audience: $("#gen-audience").value,
        collection_ids: [$("#collection").value],
        language: $("#gen-language").value
      })
    });
    const planned = await api(`/api/v1/generation-projects/${project.id}/plan`, { method: "POST" });
    $("#plan-state").textContent = "Plan établi";
    $("#plan-state").classList.add("ready");
    $("#generation-plan").className = "plan-sections";
    $("#generation-plan").innerHTML = planned.sections.map((section) => {
      const missing = section.evidence_count === 0;
      return `<div class="plan-section"><span class="plan-order">${section.order}</span><div class="plan-copy"><strong>${escapeHtml(section.title)}</strong><span>${pluralize(section.evidence_count, "preuve")}</span></div><span class="coverage-status ${missing ? "missing" : ""}"><i data-lucide="${missing ? "triangle-alert" : "circle-check"}"></i>${missing ? "Source manquante" : "Couvert"}</span></div>`;
    }).join("");
    showToast("Plan construit. Les lacunes sont signalées avant rédaction.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy($("#plan-gen"), false, "Construire le plan", "list-tree");
    renderIcons();
  }
}

function renderQuality() {
  const dashboard = state.dashboard;
  if (!dashboard) return;
  $("#metric-ocr").textContent = `${Math.round(dashboard.average_quality * 100)}%`;
  $("#metric-ready").textContent = dashboard.ready;
  $("#metric-review").textContent = dashboard.review;
  $("#metric-audit").textContent = dashboard.audit_events;
  const reviewDocuments = state.documents.filter((document) => document.status === "needs_review" || document.stamps?.some((stamp) => stamp.review_status === "needs_review"));
  $("#review-queue").innerHTML = reviewDocuments.map((document) => `
    <div class="review-item"><span class="document-icon ${document.type === "media" ? "media" : ""}"><i data-lucide="${documentIcon(document)}"></i></span><div><strong>${escapeHtml(document.display_name)}</strong><span>${document.stamps?.length ? "Cachet à confirmer" : "Qualité sous le seuil"}</span></div><button class="icon-button bordered" data-review-document="${document.id}" title="Réviser" aria-label="Réviser"><i data-lucide="arrow-right"></i></button></div>`).join("") || '<div class="compact-empty">Aucune revue prioritaire</div>';
  $$("[data-review-document]").forEach((button) => button.addEventListener("click", () => openDocument(button.dataset.reviewDocument)));
  renderIcons();
}

function wireAdmin() {
  $$(".admin-tab").forEach((button) => button.addEventListener("click", () => {
    $$(".admin-tab").forEach((tab) => tab.classList.toggle("active", tab === button));
    $$(".admin-view").forEach((view) => view.classList.toggle("active", view.id === `admin-${button.dataset.adminTab}`));
    renderIcons();
  }));

  $("#runtime-modes").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-runtime-mode]");
    if (!button || button.dataset.runtimeMode === state.runtime?.mode) return;
    await setRuntimeMode(button.dataset.runtimeMode);
  });

  $("#provider-grid").addEventListener("click", async (event) => {
    const configure = event.target.closest("[data-configure-provider]");
    const test = event.target.closest("[data-test-provider]");
    if (configure) openProviderDialog(configure.dataset.configureProvider);
    if (test) await testProvider(test.dataset.testProvider);
  });
  $("#provider-grid").addEventListener("change", async (event) => {
    const toggle = event.target.closest("[data-toggle-provider]");
    if (toggle) await toggleProvider(toggle.dataset.toggleProvider, toggle.checked);
  });

  $("#provider-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") {
      $("#provider-dialog").close();
      return;
    }
    await saveProvider();
  });
  $("#access-users").addEventListener("click", (event) => {
    const edit = event.target.closest("[data-edit-identity]");
    if (edit) openIdentityDialog(edit.dataset.editIdentity);
  });
  $("#new-grant").addEventListener("click", () => openGrantDialog());
  $("#access-grants").addEventListener("click", (event) => {
    const edit = event.target.closest("[data-edit-grant]");
    if (edit) openGrantDialog(edit.dataset.editGrant);
  });
  $("#approval-list").addEventListener("click", (event) => {
    const decide = event.target.closest("[data-decide-approval]");
    if (decide) openApprovalDialog(decide.dataset.decideApproval);
  });
  $("#identity-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") return $("#identity-dialog").close();
    await saveIdentityAccess();
  });
  $("#identity-role-options").addEventListener("change", togglePrivilegedRoleRequestFields);
  $("#grant-content-export").addEventListener("change", toggleGrantRequestFields);
  $("#grant-user").addEventListener("change", syncSelectedGrant);
  $("#grant-collection").addEventListener("change", syncSelectedGrant);
  $("#grant-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") return $("#grant-dialog").close();
    await saveCollectionGrant();
  });
  $("#revoke-grant").addEventListener("click", revokeCollectionGrant);
  $("#approval-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") return $("#approval-dialog").close();
    await decideAccessApproval(event.submitter?.value);
  });
  $("#refresh-extraction").addEventListener("click", refreshExtractionRuntime);
  $("#make-audit").addEventListener("click", openAuditDialog);
  $("#audit-scope").addEventListener("change", updateAuditContentAvailability);
  $("#audit-include-content").addEventListener("change", toggleAuditContentFields);
  $("#audit-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") {
      $("#audit-dialog").close();
      return;
    }
    await makeAuditPackage();
  });
  $("#audit-packages").addEventListener("click", async (event) => {
    const verify = event.target.closest("[data-verify-audit]");
    if (verify) await verifyAuditPackage(verify.dataset.verifyAudit, verify);
  });
}

async function loadAdmin() {
  try {
    const [runtime, providers, settings, storage, extractionRuntime, events, auditPackages, access] = await Promise.all([
      api("/api/v1/admin/ai-runtime"),
      api("/api/v1/admin/ai-providers"),
      api("/api/v1/admin/settings/effective"),
      api("/api/v1/admin/storage/status"),
      api("/api/v1/admin/extraction-runtime"),
      api("/api/v1/audit-events"),
      api("/api/v1/audit-packages"),
      api("/api/v1/admin/access-overview")
    ]);
    state.runtime = runtime;
    state.providers = providers;
    state.settings = settings;
    state.storage = storage;
    state.extractionRuntime = extractionRuntime;
    state.auditEvents = events;
    state.auditPackages = auditPackages;
    state.access = access;
    renderRuntime();
    renderProviders();
    renderSettings();
    renderAccess();
    renderAuditPackages();
    renderAuditEvents();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function setRuntimeMode(mode) {
  try {
    state.runtime = await api("/api/v1/admin/ai-runtime", {
      method: "PATCH",
      body: JSON.stringify({ mode })
    });
    state.providers = await api("/api/v1/admin/ai-providers");
    renderRuntime();
    renderProviders();
    showToast(`Mode ${runtimeLabels[mode][0]} activé.`);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderRuntime() {
  if (!state.runtime) return;
  const [label, detail, icon] = runtimeLabels[state.runtime.mode];
  $("#sidebar-runtime-label").textContent = label;
  $("#sidebar-runtime-detail").textContent = detail;
  $("#runtime-chip").classList.toggle("offline", state.runtime.mode === "offline_strict");
  $("#runtime-chip").innerHTML = `<i data-lucide="${icon}"></i><span>${escapeHtml(label)}</span>`;
  $$('[data-runtime-mode]').forEach((button) => button.classList.toggle("active", button.dataset.runtimeMode === state.runtime.mode));
  const offline = state.runtime.mode === "offline_strict";
  $("#runtime-notice").classList.toggle("cloud", !offline);
  $("#runtime-notice").innerHTML = offline
    ? '<i data-lucide="shield-check"></i><div><strong>Sortie réseau bloquée</strong><span>Aucun contenu documentaire ne peut quitter la machine.</span></div>'
    : '<i data-lucide="shield-alert"></i><div><strong>Sortie réseau contrôlée</strong><span>Seuls les fournisseurs activés et les contenus autorisés peuvent être transmis.</span></div>';
  renderIcons();
}

function renderProviders() {
  $("#provider-count").textContent = state.providers.length;
  $("#provider-grid").innerHTML = state.providers.map((provider) => {
    const disabledByRuntime = provider.kind === "cloud" && state.runtime?.mode === "offline_strict";
    return `
      <article class="provider-card ${provider.enabled ? "enabled" : ""}">
        <div class="provider-header">
          <div class="provider-identity"><span class="provider-logo ${provider.kind}"><i data-lucide="${provider.kind === "local" ? "server" : "cloud"}"></i></span><div><strong>${escapeHtml(provider.name)}</strong><span>${provider.kind === "local" ? "Sur cette machine" : "Service externe"}</span></div></div>
          <label class="switch" title="${disabledByRuntime ? "Bloqué par le mode hors ligne" : provider.enabled ? "Désactiver" : "Activer"}"><input type="checkbox" data-toggle-provider="${provider.id}" ${provider.enabled ? "checked" : ""} ${disabledByRuntime ? "disabled" : ""}/><span></span></label>
        </div>
        <div class="provider-status-row"><span class="provider-status ${provider.status}">${statusLabels[provider.status] ?? escapeHtml(provider.status)}</span><span class="provider-secret">${provider.secret_configured ? escapeHtml(provider.secret_fingerprint) : provider.kind === "cloud" ? "Aucune clé" : "Sans clé"}</span></div>
        <div class="provider-details">
          <div class="provider-detail"><span>Endpoint</span><strong title="${escapeHtml(provider.endpoint)}">${escapeHtml(provider.endpoint)}</strong></div>
          <div class="provider-detail"><span>Modèle</span><strong>${escapeHtml(provider.default_model || "Non défini")}</strong></div>
          <div class="capability-list">${provider.capabilities.map((capability) => `<span>${escapeHtml(capability)}</span>`).join("")}</div>
        </div>
        <div class="provider-actions"><button class="secondary-button" data-configure-provider="${provider.id}"><i data-lucide="settings"></i>Configurer</button><button class="secondary-button" data-test-provider="${provider.id}" ${!provider.configured ? "disabled" : ""}><i data-lucide="activity"></i>Valider</button></div>
      </article>`;
  }).join("");
  renderIcons();
}

function openProviderDialog(providerId) {
  const provider = state.providers.find((item) => item.id === providerId);
  if (!provider) return;
  $("#provider-id").value = provider.id;
  $("#provider-dialog-title").textContent = `Configurer ${provider.name}`;
  $("#provider-endpoint").value = provider.endpoint;
  $("#provider-model").value = provider.default_model ?? "";
  $("#provider-key").value = "";
  $("#provider-key-field").hidden = provider.kind === "local";
  $("#provider-key").required = provider.kind === "cloud" && !provider.secret_configured;
  $("#provider-dialog").showModal();
  renderIcons();
}

async function saveProvider() {
  const providerId = $("#provider-id").value;
  const payload = {
    endpoint: $("#provider-endpoint").value,
    default_model: $("#provider-model").value
  };
  if ($("#provider-key").value) payload.api_key = $("#provider-key").value;
  setButtonBusy($("#save-provider"), true, "Enregistrement");
  try {
    await api(`/api/v1/admin/ai-providers/${providerId}/configure`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    $("#provider-key").value = "";
    $("#provider-dialog").close();
    state.providers = await api("/api/v1/admin/ai-providers");
    renderProviders();
    showToast("Configuration enregistrée sans exposer la clé.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy($("#save-provider"), false, "Enregistrer", "save");
  }
}

async function toggleProvider(providerId, enabled) {
  try {
    await api(`/api/v1/admin/ai-providers/${providerId}/${enabled ? "enable" : "disable"}`, { method: "POST" });
    state.providers = await api("/api/v1/admin/ai-providers");
    renderProviders();
    showToast(`Fournisseur ${enabled ? "activé" : "désactivé"}.`);
  } catch (error) {
    showToast(error.message, "error");
    renderProviders();
  }
}

async function testProvider(providerId) {
  try {
    const result = await api(`/api/v1/admin/ai-providers/${providerId}/test`, { method: "POST" });
    const message = result.status === "blocked"
      ? "Validation bloquée par le mode hors ligne. Aucun appel réseau effectué."
      : "Configuration valide. Aucun contenu ni appel facturable envoyé.";
    showToast(message, result.status === "blocked" ? "error" : "success");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderSettings() {
  if (!state.settings) return;
  const savedAt = state.storage?.last_saved_at ? formatDate(state.storage.last_saved_at) : "En attente";
  const settings = [
    ["Tenant", state.settings.tenant_id],
    ["Priorité", state.settings.precedence.join(" → ")],
    ["Confiance OCR minimale", state.settings.thresholds.ocr_min_confidence],
    ["Couverture citation minimale", state.settings.thresholds.citation_min_coverage],
    ["Preuves minimales avant réponse", state.settings.thresholds.abstention_min_evidence],
    ["Politiques chargées", state.settings.policies.length],
    ["Persistance", state.storage?.backend === "local_json" ? "Snapshot local atomique" : "Mémoire"],
    ["Dernière sauvegarde", savedAt],
    ["Secrets sur disque", state.storage?.secrets_persisted ? "Oui" : "Non"],
    ["Extraction PDF/Office", extractionFormatsReady() ? "Locale disponible" : "Dégradée"],
    ["Moteur OCR", ocrRuntimeLabel()],
    ["Rendu PDF", state.extractionRuntime?.pdf_renderer?.available ? "Poppler disponible" : "Indisponible"]
  ];
  $("#admin-settings").innerHTML = settings.map(([label, value]) => `<div class="setting-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
  $("#storage-summary-title").textContent = state.storage?.last_error ? "Persistance dégradée" : "État durable actif";
  $("#storage-summary-detail").textContent = state.storage?.last_error
    ? state.storage.last_error
    : `Catalogue restaurable · ${state.storage?.state_file ?? "data/state.json"}`;
}

async function refreshExtractionRuntime() {
  const button = $("#refresh-extraction");
  setButtonBusy(button, true, "Détection");
  try {
    state.extractionRuntime = await api("/api/v1/admin/extraction-runtime/refresh", { method: "POST" });
    renderSettings();
    showToast(state.extractionRuntime.ocr?.multilingual_ready
      ? "OCR local français, arabe et anglais opérationnel."
      : "Moteurs actualisés. Les composants manquants restent signalés.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy(button, false, "Actualiser les moteurs", "refresh-cw");
  }
}

function ocrRuntimeLabel() {
  const ocr = state.extractionRuntime?.ocr;
  if (!ocr?.available) return "Non installé";
  if (ocr.multilingual_ready) return `Tesseract ${ocr.version} · FRA + ARA + ENG`;
  return `Tesseract ${ocr.version ?? ""} · langues manquantes : ${(ocr.missing_languages ?? []).join(", ")}`;
}

function extractionFormatsReady() {
  const formats = state.extractionRuntime?.formats;
  return Boolean(formats?.pdf && formats?.docx && formats?.xlsx && formats?.pptx);
}

function renderAuditEvents() {
  $("#audit-event-count").textContent = state.auditEvents.length;
  $("#audit-events").innerHTML = state.auditEvents.slice(0, 30).map((event) => `
    <div class="audit-event"><span class="audit-event-icon"><i data-lucide="${auditIcon(event.action)}"></i></span><div class="audit-event-copy"><strong>${escapeHtml(auditLabel(event.action))}</strong><span>${escapeHtml(event.actor)} · ${escapeHtml(event.subject.type)}:${escapeHtml(event.subject.id)}</span></div><time>${formatDate(event.at)}</time></div>`).join("") || '<div class="compact-empty">Aucun événement</div>';
  renderIcons();
}

function renderAuditPackages() {
  $("#audit-packages").innerHTML = state.auditPackages.slice(0, 8).map((auditPackage) => {
    const lifecycleStatus = auditPackage.status === "available" && Date.parse(auditPackage.expires_at) <= Date.now()
      ? "expired"
      : auditPackage.status;
    const integrityStatus = auditPackage.verification?.status ?? "invalid";
    const downloadable = lifecycleStatus === "available" && integrityStatus === "valid";
    const packageCode = auditPackage.id.split("_")[1]?.slice(0, 12).toUpperCase() ?? auditPackage.id;
    return `
      <article class="audit-package-row">
        <span class="audit-package-icon"><i data-lucide="package-check"></i></span>
        <div class="audit-package-identity"><strong>${escapeHtml(packageCode)}</strong><span>${formatDate(auditPackage.generated_at)} · ${formatBytes(auditPackage.artifact?.size ?? 0)}</span></div>
        <div class="audit-package-scope"><span>Périmètre</span><strong>${escapeHtml(auditScopeLabel(auditPackage.scope))} · ${auditPackage.include_content ? "contenu" : "métadonnées"}</strong></div>
        <span class="audit-package-status ${integrityStatus === "valid" && lifecycleStatus === "available" ? "valid" : "blocked"}"><i data-lucide="${integrityStatus === "valid" ? "badge-check" : "shield-alert"}"></i>${escapeHtml(lifecycleStatus === "available" ? statusLabels[integrityStatus] : statusLabels[lifecycleStatus])}</span>
        <div class="audit-package-actions">
          <button class="secondary-button compact-button" data-verify-audit="${auditPackage.id}"><i data-lucide="shield-check"></i>Vérifier</button>
          ${downloadable
            ? `<a class="icon-button bordered" href="/api/v1/audit-packages/${auditPackage.id}/download" title="Télécharger le ZIP" aria-label="Télécharger le ZIP"><i data-lucide="download"></i></a>`
            : '<button class="icon-button bordered" disabled title="Téléchargement indisponible" aria-label="Téléchargement indisponible"><i data-lucide="download"></i></button>'}
        </div>
      </article>`;
  }).join("") || '<div class="compact-empty audit-package-empty">Aucun paquet scellé</div>';
  renderIcons();
}

function renderAccess() {
  if (!state.access) return;
  const roleById = new Map(state.access.roles.map((role) => [role.id, role]));
  const userById = new Map(state.access.users.map((user) => [user.id, user]));
  const collectionById = new Map(state.collections.map((collection) => [collection.id, collection]));
  const canAssignRoles = state.session?.global_permissions.includes("role.assign");
  const canManageGrants = state.session?.global_permissions.includes("collection.manage");
  const canApproveContent = state.session?.global_permissions.includes("audit.content_export.approve");
  $("#access-auth-mode").textContent = state.access.authentication.mode === "required" ? "OIDC requis" : "Local contrôlé";
  $("#access-user-count").textContent = state.access.users.length;
  $("#access-role-count").textContent = state.access.roles.length;
  $("#new-grant").hidden = !canManageGrants;
  $("#access-users").innerHTML = state.access.users.map((user) => {
    const activeRoles = user.role_ids.map((roleId) => roleById.get(roleId)?.label).filter(Boolean);
    const pendingRoles = user.privileged_role_request?.status === "pending"
      ? user.privileged_role_request.role_ids.map((roleId) => `${roleById.get(roleId)?.label ?? roleId} en attente`)
      : [];
    const roles = [...activeRoles, ...pendingRoles].join(" · ") || "Aucun rôle";
    const grants = state.access.collection_grants.filter((grant) => grant.user_id === user.id && grant.status === "active").length;
    const current = user.id === state.session?.id;
    return `
      <article class="access-user-row">
        <span class="access-avatar">${escapeHtml(initials(user.display_name))}</span>
        <div class="access-user-copy"><strong>${escapeHtml(user.display_name)}${current ? ' <span class="current-marker">Actif</span>' : ""}</strong><span>${escapeHtml(user.email)} · ${escapeHtml(user.identity_provider)}</span></div>
        <div class="access-user-role"><span>Rôles</span><strong>${escapeHtml(roles)}</strong></div>
        <span class="access-count">${grants} ${grants > 1 ? "collections" : "collection"}</span>
        <span class="access-status ${user.status === "active" ? "active" : "suspended"}">${user.status === "active" ? "Actif" : "Suspendu"}</span>
        ${canAssignRoles ? `<button class="icon-button bordered" data-edit-identity="${escapeHtml(user.id)}" title="Modifier les rôles" aria-label="Modifier les rôles de ${escapeHtml(user.display_name)}"><i data-lucide="user-cog"></i></button>` : ""}
      </article>`;
  }).join("");
  $("#access-grants").innerHTML = state.access.collection_grants.filter((grant) => grant.status === "active").map((grant) => {
    const user = userById.get(grant.user_id);
    const collection = collectionById.get(grant.collection_id);
    const pending = grant.content_export_request?.status === "pending";
    return `
      <article class="access-grant-row">
        <span class="access-grant-icon"><i data-lucide="folder-key"></i></span>
        <div><strong>${escapeHtml(collection?.name ?? grant.collection_id)}</strong><span>${escapeHtml(user?.display_name ?? grant.user_id)}</span></div>
        <span class="access-level">${escapeHtml(accessLevelLabel(grant.access_level))}</span>
        <span class="content-export ${grant.content_export ? "allowed" : pending ? "pending" : "blocked"}"><i data-lucide="${grant.content_export ? "file-lock-2" : pending ? "clock-3" : "lock-keyhole"}"></i>${grant.content_export ? "Contenu autorisé" : pending ? "Décision requise" : "Métadonnées"}</span>
        ${canManageGrants ? `<button class="icon-button bordered" data-edit-grant="${escapeHtml(grant.id)}" title="Modifier l’habilitation" aria-label="Modifier l’habilitation"><i data-lucide="settings-2"></i></button>` : ""}
      </article>`;
  }).join("") || '<div class="compact-empty">Aucune habilitation</div>';
  const approvals = [
    ...(state.access.pending_content_export_approvals ?? []).map((approval) => ({ ...approval, type: "content_export", target_id: approval.grant_id })),
    ...(state.access.pending_privileged_role_approvals ?? []).map((approval) => ({ ...approval, type: "privileged_roles", target_id: approval.user_id }))
  ].sort((left, right) => String(right.requested_at).localeCompare(String(left.requested_at), "en"));
  $("#approval-queue").hidden = approvals.length === 0;
  $("#approval-count").textContent = approvals.length;
  $("#approval-list").innerHTML = approvals.map((approval) => {
    const user = userById.get(approval.user_id);
    const requester = userById.get(approval.requested_by);
    const collection = approval.type === "content_export" ? collectionById.get(approval.collection_id) : null;
    const roleLabels = approval.type === "privileged_roles"
      ? approval.role_ids.map((roleId) => roleById.get(roleId)?.label ?? roleId).join(" · ")
      : "";
    const canDecide = approval.requested_by !== state.session?.id && (approval.type === "privileged_roles"
      ? state.session?.global_permissions.includes("access.approve")
      : canApproveContent && state.session?.collection_grants.some((grant) =>
        grant.collection_id === approval.collection_id && grant.permissions.includes("audit.metadata")));
    return `
      <article class="approval-row">
        <span class="approval-icon"><i data-lucide="${approval.type === "privileged_roles" ? "badge-plus" : "git-pull-request-arrow"}"></i></span>
        <div><strong>${escapeHtml(user?.display_name ?? approval.user_id)}</strong><span>${escapeHtml(approval.type === "privileged_roles" ? roleLabels : collection?.name ?? approval.collection_id)} · demandé par ${escapeHtml(requester?.display_name ?? approval.requested_by)}</span></div>
        <time>${formatDate(approval.requested_at)}</time>
        ${canDecide
          ? `<button class="secondary-button compact-button" data-decide-approval="${escapeHtml(`${approval.type}:${approval.target_id}`)}"><i data-lucide="user-round-check"></i>Décider</button>`
          : '<span class="approval-separation"><i data-lucide="users-round"></i>Second valideur requis</span>'}
      </article>`;
  }).join("");
  renderIcons();
}

function openIdentityDialog(userId) {
  const user = state.access?.users.find((candidate) => candidate.id === userId);
  if (!user) return;
  $("#identity-id").value = user.id;
  $("#identity-revision").value = user.revision;
  $("#identity-dialog-title").textContent = user.display_name;
  $("#identity-dialog-summary").innerHTML = `<span class="access-avatar">${escapeHtml(initials(user.display_name))}</span><div><strong>${escapeHtml(user.email)}</strong><span>${escapeHtml(user.identity_provider)} · ${escapeHtml(user.idp_subject)}</span></div>`;
  const pendingRoles = user.privileged_role_request?.status === "pending" ? user.privileged_role_request.role_ids : [];
  $("#identity-role-options").innerHTML = state.access.roles.map((role) => `
    <label class="role-option"><span><strong>${escapeHtml(role.label)}</strong><small>${pendingRoles.includes(role.id) ? "Approbation en attente" : `${role.permissions.length} permissions globales`}</small></span><input type="checkbox" value="${escapeHtml(role.id)}" ${user.role_ids.includes(role.id) || pendingRoles.includes(role.id) ? "checked" : ""} /></label>`).join("");
  $("#identity-privileged-justification").value = user.privileged_role_request?.status === "pending" ? user.privileged_role_request.justification : "";
  $("#identity-active").checked = user.status === "active";
  $("#identity-active").disabled = user.id === state.session?.id;
  togglePrivilegedRoleRequestFields();
  $("#identity-dialog").showModal();
  renderIcons();
}

async function saveIdentityAccess() {
  const button = $("#save-identity");
  const userId = $("#identity-id").value;
  const roleIds = $$("#identity-role-options input:checked").map((input) => input.value);
  setButtonBusy(button, true, "Enregistrement");
  try {
    await api(`/api/v1/admin/users/${encodeURIComponent(userId)}/access`, {
      method: "PATCH",
      body: JSON.stringify({
        expected_revision: Number($("#identity-revision").value),
        role_ids: roleIds,
        status: $("#identity-active").checked ? "active" : "suspended",
        justification: $("#identity-privileged-justification").value.trim()
      })
    });
    $("#identity-dialog").close();
    state.session = await api("/api/v1/session");
    await loadAdmin();
    showToast("Rôles et statut mis à jour avec traçabilité.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy(button, false, "Enregistrer", "save");
  }
}

function togglePrivilegedRoleRequestFields() {
  const user = state.access?.users.find((candidate) => candidate.id === $("#identity-id").value);
  if (!user) return;
  const privilegedRoleIds = new Set(["role_platform_admin", "role_auditor"]);
  const selectedRoleIds = $$("#identity-role-options input:checked").map((input) => input.value);
  const hasPrivilegedAddition = selectedRoleIds.some((roleId) => privilegedRoleIds.has(roleId) && !user.role_ids.includes(roleId));
  $("#identity-privileged-justification-field").hidden = !hasPrivilegedAddition;
  $("#identity-privileged-justification").required = hasPrivilegedAddition;
}

function openGrantDialog(grantId = "") {
  const users = state.access.users;
  const activeUsers = state.access.users.filter((user) => user.status === "active");
  $("#grant-user").innerHTML = users.map((user) => `<option value="${escapeHtml(user.id)}">${escapeHtml(user.display_name)}${user.status === "suspended" ? " · suspendu" : ""}</option>`).join("");
  $("#grant-collection").innerHTML = state.collections.map((collection) => `<option value="${escapeHtml(collection.id)}">${escapeHtml(collection.name)}</option>`).join("");
  $("#grant-user").disabled = Boolean(grantId);
  $("#grant-collection").disabled = Boolean(grantId);
  $("#grant-revocation-field").hidden = true;
  $("#grant-revocation-justification").required = false;
  $("#grant-revocation-justification").value = "";
  $("#revoke-grant").innerHTML = '<i data-lucide="folder-x"></i>Révoquer';
  const grantItem = grantId ? state.access.collection_grants.find((candidate) => candidate.id === grantId) : findUnassignedGrantPair(activeUsers);
  if (grantId && !grantItem) return;
  if (grantItem && grantId) {
    fillGrantDialog(grantItem);
  } else {
    const pair = grantItem;
    $("#grant-id").value = "";
    $("#grant-revision").value = "";
    $("#grant-dialog-title").textContent = "Ajouter une habilitation";
    if (pair) {
      $("#grant-user").value = pair.userId;
      $("#grant-collection").value = pair.collectionId;
    }
    $("#grant-access-level").value = "viewer";
    $("#grant-content-export").checked = false;
    $("#grant-request-justification").value = "";
    $("#revoke-grant").hidden = true;
    toggleGrantRequestFields();
  }
  $("#grant-dialog").showModal();
  renderIcons();
}

function findUnassignedGrantPair(users) {
  for (const user of users) {
    for (const collection of state.collections) {
      const existing = state.access.collection_grants.find((grantItem) =>
        grantItem.user_id === user.id && grantItem.collection_id === collection.id && grantItem.status === "active");
      if (!existing) return { userId: user.id, collectionId: collection.id };
    }
  }
  return users[0] && state.collections[0] ? { userId: users[0].id, collectionId: state.collections[0].id } : null;
}

function syncSelectedGrant() {
  const existing = state.access.collection_grants.find((grantItem) =>
    grantItem.user_id === $("#grant-user").value && grantItem.collection_id === $("#grant-collection").value);
  if (existing) fillGrantDialog(existing, false);
  else {
    $("#grant-id").value = "";
    $("#grant-revision").value = "";
    $("#grant-dialog-title").textContent = "Ajouter une habilitation";
    $("#grant-access-level").value = "viewer";
    $("#grant-content-export").checked = false;
    $("#grant-request-justification").value = "";
    $("#revoke-grant").hidden = true;
    toggleGrantRequestFields();
  }
}

function fillGrantDialog(grantItem, lockSelectors = true) {
  $("#grant-id").value = grantItem.id;
  $("#grant-revision").value = grantItem.revision;
  $("#grant-dialog-title").textContent = grantItem.status === "revoked" ? "Réactiver l’habilitation" : "Modifier l’habilitation";
  $("#grant-user").value = grantItem.user_id;
  $("#grant-collection").value = grantItem.collection_id;
  $("#grant-user").disabled = lockSelectors;
  $("#grant-collection").disabled = lockSelectors;
  $("#grant-access-level").value = grantItem.access_level;
  $("#grant-content-export").checked = grantItem.content_export || grantItem.content_export_request?.status === "pending";
  $("#grant-request-justification").value = grantItem.content_export_request?.status === "pending" ? grantItem.content_export_request.justification : "";
  $("#revoke-grant").hidden = grantItem.status !== "active";
  toggleGrantRequestFields();
}

function toggleGrantRequestFields() {
  const grantItem = state.access?.collection_grants.find((candidate) => candidate.id === $("#grant-id").value);
  const needsRequest = $("#grant-content-export").checked && !grantItem?.content_export;
  const pending = grantItem?.content_export_request?.status === "pending";
  $("#grant-request-justification-field").hidden = !needsRequest;
  $("#grant-request-justification").required = needsRequest;
  $("#grant-content-help").textContent = grantItem?.content_export
    ? "Droit actuellement actif. Le désactiver provoque une révocation immédiate."
    : pending
      ? "La demande est en attente d’une seconde identité habilitée."
      : "Une seconde identité devra approuver ce droit sensible.";
  if (needsRequest && !$("#grant-request-justification").value) $("#grant-request-justification").focus();
}

async function saveCollectionGrant() {
  const button = $("#save-grant");
  const userId = $("#grant-user").value;
  const collectionId = $("#grant-collection").value;
  const revision = $("#grant-revision").value;
  setButtonBusy(button, true, "Enregistrement");
  try {
    const grantItem = await api(`/api/v1/admin/collection-grants/users/${encodeURIComponent(userId)}/collections/${encodeURIComponent(collectionId)}`, {
      method: "PUT",
      body: JSON.stringify({
        ...(revision ? { expected_revision: Number(revision) } : {}),
        access_level: $("#grant-access-level").value,
        request_content_export: $("#grant-content-export").checked,
        justification: $("#grant-request-justification").value.trim()
      })
    });
    $("#grant-dialog").close();
    state.session = await api("/api/v1/session");
    await loadAdmin();
    showToast(grantItem.content_export_request?.status === "pending"
      ? "Habilitation enregistrée; export de contenu en attente d’un second valideur."
      : "Habilitation mise à jour.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy(button, false, "Enregistrer", "save");
  }
}

async function revokeCollectionGrant() {
  const field = $("#grant-revocation-field");
  if (field.hidden) {
    field.hidden = false;
    $("#grant-revocation-justification").required = true;
    $("#grant-revocation-justification").focus();
    $("#revoke-grant").innerHTML = '<i data-lucide="folder-x"></i>Confirmer la révocation';
    renderIcons();
    return;
  }
  if (!$("#grant-revocation-justification").reportValidity()) return;
  const button = $("#revoke-grant");
  setButtonBusy(button, true, "Révocation");
  try {
    await api(`/api/v1/admin/collection-grants/${encodeURIComponent($("#grant-id").value)}`, {
      method: "DELETE",
      body: JSON.stringify({
        expected_revision: Number($("#grant-revision").value),
        justification: $("#grant-revocation-justification").value.trim()
      })
    });
    $("#grant-dialog").close();
    state.session = await api("/api/v1/session");
    await loadAdmin();
    showToast("Habilitation révoquée immédiatement.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy(button, false, "Révoquer", "folder-x");
  }
}

function openApprovalDialog(reference) {
  const [type, ...targetParts] = reference.split(":");
  const targetId = targetParts.join(":");
  const approval = type === "privileged_roles"
    ? state.access.pending_privileged_role_approvals.find((candidate) => candidate.user_id === targetId)
    : state.access.pending_content_export_approvals.find((candidate) => candidate.grant_id === targetId);
  if (!approval) return;
  const user = state.access.users.find((candidate) => candidate.id === approval.user_id);
  const requester = state.access.users.find((candidate) => candidate.id === approval.requested_by);
  const collection = type === "content_export" ? state.collections.find((candidate) => candidate.id === approval.collection_id) : null;
  const roleById = new Map(state.access.roles.map((role) => [role.id, role]));
  const scopeLabel = type === "privileged_roles"
    ? approval.role_ids.map((roleId) => roleById.get(roleId)?.label ?? roleId).join(" · ")
    : collection?.name ?? approval.collection_id;
  $("#approval-type").value = type;
  $("#approval-grant-id").value = targetId;
  $("#approval-revision").value = approval.revision;
  $("#approval-justification").value = "";
  $("#approval-dialog-summary").innerHTML = `<div><span>Bénéficiaire</span><strong>${escapeHtml(user?.display_name ?? approval.user_id)}</strong></div><div><span>${type === "privileged_roles" ? "Rôles" : "Collection"}</span><strong>${escapeHtml(scopeLabel)}</strong></div><div><span>Demandeur</span><strong>${escapeHtml(requester?.display_name ?? approval.requested_by)}</strong></div><blockquote>${escapeHtml(approval.justification)}</blockquote>`;
  $("#approval-dialog").showModal();
  renderIcons();
}

async function decideAccessApproval(decision) {
  if (!["approve", "reject"].includes(decision)) return;
  const button = decision === "approve" ? $("#approve-approval") : $("#reject-approval");
  const approvalType = $("#approval-type").value;
  const targetId = $("#approval-grant-id").value;
  const endpoint = approvalType === "privileged_roles"
    ? `/api/v1/admin/users/${encodeURIComponent(targetId)}/privileged-role-decisions`
    : `/api/v1/admin/collection-grants/${encodeURIComponent(targetId)}/content-export-decisions`;
  setButtonBusy(button, true, decision === "approve" ? "Approbation" : "Refus");
  try {
    await api(endpoint, {
      method: "POST",
      body: JSON.stringify({
        expected_revision: Number($("#approval-revision").value),
        decision,
        justification: $("#approval-justification").value.trim()
      })
    });
    $("#approval-dialog").close();
    state.session = await api("/api/v1/session");
    await loadAdmin();
    showToast(decision === "approve" ? "Droit sensible approuvé." : "Demande de droit sensible refusée.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy(button, false, decision === "approve" ? "Approuver" : "Refuser", decision === "approve" ? "check-circle-2" : "x-circle");
  }
}

async function makeAuditPackage() {
  const button = $("#create-audit-package");
  const [scopeType, ...scopeValueParts] = $("#audit-scope").value.split(":");
  const includeContent = $("#audit-include-content").checked;
  setButtonBusy(button, true, "Création");
  try {
    const auditPackage = await api("/api/v1/audit-packages", {
      method: "POST",
      body: JSON.stringify({
        scope: { type: scopeType, value: scopeValueParts.join(":") },
        purpose: "Contrôle et traçabilité",
        include_content: includeContent,
        justification: includeContent ? $("#audit-justification").value.trim() : "",
        expires_in_days: Number($("#audit-expiry").value)
      })
    });
    $("#audit-dialog").close();
    await loadAdmin();
    showToast(`Paquet ${auditPackage.id.split("_")[1].slice(0, 8)} disponible et signé.`);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy(button, false, "Créer et signer", "package-check");
  }
}

function openAuditDialog() {
  const metadataGrants = (state.session?.collection_grants ?? [])
    .filter((grant) => grant.permissions.includes("audit.metadata"));
  const collectionById = new Map(state.collections.map((collection) => [collection.id, collection]));
  const authorizedCollectionIds = new Set(metadataGrants.map((grant) => grant.collection_id));
  const options = [];
  if (state.collections.length && state.collections.every((collection) => authorizedCollectionIds.has(collection.id))) {
    options.push('<option value="workspace:current">Espace de travail complet</option>');
  }
  for (const grant of metadataGrants) {
    const collection = collectionById.get(grant.collection_id);
    if (collection) options.push(`<option value="collection:${escapeHtml(collection.id)}">${escapeHtml(collection.name)}</option>`);
  }
  if (!options.length) {
    showToast("Aucun périmètre d’audit n’est autorisé pour cette identité.", "error");
    return;
  }
  $("#audit-scope").innerHTML = options.join("");
  $("#audit-expiry").value = "7";
  $("#audit-include-content").checked = false;
  $("#audit-justification").value = "";
  updateAuditContentAvailability();
  $("#audit-dialog").showModal();
  renderIcons();
}

function updateAuditContentAvailability() {
  const [scopeType, ...scopeValueParts] = $("#audit-scope").value.split(":");
  const scopeValue = scopeValueParts.join(":");
  const contentCollections = new Set((state.session?.collection_grants ?? [])
    .filter((grant) => grant.permissions.includes("audit.content_export"))
    .map((grant) => grant.collection_id));
  const contentAllowed = scopeType === "workspace"
    ? state.collections.length > 0 && state.collections.every((collection) => contentCollections.has(collection.id))
    : scopeType === "collection" && contentCollections.has(scopeValue);
  $("#audit-include-content").disabled = !contentAllowed;
  $("#audit-content-option").classList.toggle("blocked", !contentAllowed);
  $("#audit-content-help").textContent = contentAllowed
    ? "Ajoute les textes extraits, segments, figures et transcriptions autorisés."
    : "Cette identité peut exporter uniquement les métadonnées de ce périmètre.";
  if (!contentAllowed) $("#audit-include-content").checked = false;
  toggleAuditContentFields();
}

function toggleAuditContentFields() {
  const includeContent = $("#audit-include-content").checked;
  $("#audit-justification-field").hidden = !includeContent;
  $("#audit-justification").required = includeContent;
  if (includeContent) $("#audit-justification").focus();
}

async function verifyAuditPackage(packageId, button) {
  setButtonBusy(button, true, "Vérification");
  try {
    const verification = await api(`/api/v1/audit-packages/${packageId}/verify`, {
      method: "POST",
      body: "{}"
    });
    await loadAdmin();
    showToast(verification.status === "valid"
      ? `Paquet vérifié : ${verification.files_verified} empreintes conformes.`
      : "Le paquet a été altéré et son téléchargement est bloqué.", verification.status === "valid" ? "success" : "error");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    setButtonBusy(button, false, "Vérifier", "shield-check");
  }
}

function auditScopeLabel(scope) {
  if (scope?.type === "workspace") return "Espace actuel";
  if (scope?.type === "collection") return state.collections.find((collection) => collection.id === scope.value)?.name ?? "Collection";
  if (scope?.type === "document") return "Document";
  if (scope?.type === "batch") return "Lot";
  if (scope?.type === "question") return "Question";
  if (scope?.type === "generation_project") return "Projet";
  return "Périmètre contrôlé";
}

async function refreshAll() {
  const [collections, documents, batches, dashboard, runtime, session] = await Promise.all([
    api("/api/v1/collections"),
    api("/api/v1/documents"),
    api("/api/v1/batches"),
    api("/api/v1/dashboard"),
    api("/api/v1/admin/ai-runtime"),
    api("/api/v1/session")
  ]);
  state.collections = collections;
  state.documents = documents;
  state.batches = batches;
  state.dashboard = dashboard;
  state.runtime = runtime;
  state.session = session;
  const userButton = $("#current-user");
  userButton.textContent = initials(session.display_name);
  userButton.title = `${session.display_name} · ${session.roles.join(", ")}`;
  userButton.setAttribute("aria-label", `Identité active : ${session.display_name}`);
  renderCollections();
  renderDocumentFilters();
  renderDocuments();
  renderRecentBatches();
  renderQuality();
  renderRuntime();
}

function renderCollections() {
  const options = state.collections.map((collection) => `<option value="${collection.id}">${escapeHtml(collection.name)} · ${collection.documents}</option>`).join("");
  $("#collection").innerHTML = options;
  $("#question-collection").innerHTML = options;
}

function renderDocumentFilters() {
  const current = $("#library-type").value;
  const types = [...new Set(state.documents.map((document) => document.type))].sort();
  $("#library-type").innerHTML = '<option value="">Tous les types</option>' + types.map((type) => `<option value="${type}">${escapeHtml(typeLabel(type))}</option>`).join("");
  $("#library-type").value = current;
}

function renderRecentBatches() {
  const batches = state.batches.slice(0, 3);
  $("#recent-batches").innerHTML = batches.map((batch) => `
    <article class="recent-batch"><i data-lucide="package-check"></i><div><strong>${batch.id.split("_")[1]?.slice(0, 12).toUpperCase()}</strong><span>${pluralize(batch.files.length, "fichier")} · ${statusLabels[batch.status] ?? batch.status}</span></div><time>${formatDate(batch.updated_at)}</time></article>`).join("") || '<div class="compact-empty">Aucun lot récent</div>';
  renderIcons();
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Dossier-User": state.session?.id ?? "user_demo",
      ...(options.headers ?? {})
    }
  });
  if (!response.ok) {
    let payload;
    try { payload = await response.json(); } catch { payload = {}; }
    const error = new Error(payload.detail || payload.title || response.statusText);
    error.code = payload.code;
    throw error;
  }
  return response.json();
}

function idempotentHeaders() {
  return { "Idempotency-Key": crypto.randomUUID() };
}

async function fileToBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function setButtonBusy(button, busy, label, icon = "loader-circle") {
  button.disabled = busy;
  button.innerHTML = `<i data-lucide="${icon}"></i>${label ? `<span>${escapeHtml(label)}</span>` : ""}`;
  if (busy) button.querySelector("svg")?.classList.add("spin");
  renderIcons();
}

function showToast(message, type = "success") {
  const toast = document.createElement("div");
  toast.className = `toast ${type === "error" ? "error" : ""}`;
  toast.innerHTML = `<i data-lucide="${type === "error" ? "circle-alert" : "circle-check"}"></i><span>${escapeHtml(message)}</span><button class="icon-button" title="Fermer" aria-label="Fermer"><i data-lucide="x"></i></button>`;
  toast.querySelector("button").addEventListener("click", () => toast.remove());
  $("#toast-region").append(toast);
  renderIcons();
  window.setTimeout(() => toast.remove(), 5200);
}

function renderIcons() {
  window.lucide?.createIcons({ attrs: { "aria-hidden": "true" } });
}

function fileKey(file) {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

function fileIcon(name) {
  if (/\.pdf$/i.test(name)) return "file-text";
  if (/\.(png|jpe?g|tiff?|webp)$/i.test(name)) return "file-image";
  if (/\.(mp3|wav|m4a|ogg)$/i.test(name)) return "file-audio";
  if (/\.(mp4|mov|mkv|webm)$/i.test(name)) return "file-video";
  if (/\.(xls|xlsx|csv)$/i.test(name)) return "sheet";
  if (/\.(ppt|pptx)$/i.test(name)) return "presentation";
  return "file";
}

function documentIcon(document) {
  if (document.type === "media") return "audio-lines";
  if (document.type === "rapport") return "chart-no-axes-combined";
  if (document.type === "contrat") return "file-signature";
  if (document.type === "procedure") return "list-checks";
  return "file-text";
}

function isMedia(name) {
  return /\.(mp3|wav|m4a|ogg|mp4|mov|mkv|webm)$/i.test(name);
}

function guessMime(name) {
  if (/\.pdf$/i.test(name)) return "application/pdf";
  if (/\.txt$/i.test(name)) return "text/plain";
  if (/\.md$/i.test(name)) return "text/markdown";
  if (/\.json$/i.test(name)) return "application/json";
  if (/\.csv$/i.test(name)) return "text/csv";
  if (/\.(png|jpe?g|tiff?)$/i.test(name)) return "image/*";
  if (/\.(mp3|wav|m4a)$/i.test(name)) return "audio/*";
  if (/\.(mp4|mov|mkv)$/i.test(name)) return "video/*";
  return "application/octet-stream";
}

function typeLabel(type) {
  return {
    reglement: "Règlement",
    procedure: "Procédure",
    rapport: "Rapport",
    contrat: "Contrat",
    media: "Média",
    autre: "Autre"
  }[type] ?? type;
}

function initials(value) {
  return String(value ?? "U")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase("fr"))
    .join("") || "U";
}

function accessLevelLabel(level) {
  return { viewer: "Lecture", contributor: "Contribution", manager: "Gestion" }[level] ?? level;
}

function auditIcon(action) {
  if (action.startsWith("batch")) return "scan-line";
  if (action.startsWith("question")) return "message-square-text";
  if (action.startsWith("generation")) return "file-output";
  if (action.startsWith("audit")) return "package-check";
  if (action.startsWith("ai_provider")) return "cpu";
  if (action.startsWith("ai_runtime")) return "sliders-horizontal";
  if (action.startsWith("identity")) return "user-cog";
  if (action.startsWith("collection_grant")) return "folder-key";
  if (action.startsWith("content_export")) return "user-round-check";
  if (action.startsWith("privileged_role")) return "badge-check";
  return "scroll-text";
}

function auditLabel(action) {
  const labels = {
    "batch.created": "Lot créé",
    "batch.files_added": "Originaux ajoutés",
    "batch.started": "Analyse lancée",
    "question.answered": "Question traitée",
    "generation.created": "Projet créé",
    "generation.planned": "Plan généré",
    "audit_package.available": "Paquet d’audit disponible",
    "audit_package.verified": "Paquet d’audit vérifié",
    "audit_package.downloaded": "Paquet d’audit téléchargé",
    "audit_package.revoked": "Paquet d’audit révoqué",
    "ai_runtime.updated": "Mode d’exécution modifié",
    "ai_provider.configured": "Fournisseur configuré",
    "ai_provider.enabled": "Fournisseur activé",
    "ai_provider.disabled": "Fournisseur désactivé",
    "identity.access_updated": "Accès de l’identité modifiés",
    "collection_grant.updated": "Habilitation mise à jour",
    "collection_grant.revoked": "Habilitation révoquée",
    "content_export.requested": "Export de contenu demandé",
    "content_export.approved": "Export de contenu approuvé",
    "content_export.rejected": "Export de contenu refusé",
    "privileged_role.requested": "Rôle privilégié demandé",
    "privileged_role.approved": "Rôle privilégié approuvé",
    "privileged_role.rejected": "Rôle privilégié refusé"
  };
  return labels[action] ?? action;
}

function formatLocator(locator) {
  if (!locator) return "Emplacement non déterminé";
  if (locator.type === "page") return `Page ${locator.page}`;
  if (locator.type === "slide") return `Diapositive ${locator.slide}`;
  if (locator.type === "sheet_range") return `${locator.sheet} · ${locator.range}`;
  if (locator.type === "paragraph") return `Paragraphe ${locator.paragraph}`;
  if (locator.type === "table_row") return `Tableau ${locator.table} · ligne ${locator.row}`;
  if (locator.type === "inline_shape") return `Image intégrée ${locator.index}`;
  return "Emplacement structuré";
}

function metadataItem(label, value) {
  return `<div class="metadata-item"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value ?? "-")}</strong></div>`;
}

function pluralize(count, singular) {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

function formatBytes(bytes) {
  if (!bytes) return "0 octet";
  const units = ["octets", "Ko", "Mo", "Go"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / (1024 ** exponent);
  return `${value.toLocaleString("fr-FR", { maximumFractionDigits: exponent ? 1 : 0 })} ${units[exponent]}`;
}

function formatDate(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function formatTime(value) {
  return new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));
}

function formatDuration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}
