import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "file:///C:/Users/XPS/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs";

const baseUrl = process.env.APP_URL ?? "http://localhost:5175";
const artifactsDir = new URL("../artifacts/", import.meta.url);
await mkdir(artifactsDir, { recursive: true });
const screenshotPath = (name) => fileURLToPath(new URL(name, artifactsDir));

const browser = await chromium.launch({
  headless: true,
  executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
});
const issues = [];

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  page.on("console", (message) => {
    if (message.type() === "error") issues.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => issues.push(`pageerror: ${error.message}`));

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.locator("#file-input").setInputFiles({
    name: "note-budget-2027.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Le budget de maintenance approuve pour 2027 est de 420000 dirhams.")
  });
  await page.locator("#analyze").click();
  await page.locator("#batch-state").filter({ hasText: "Prêt" }).waitFor({ timeout: 10_000 });
  await page.screenshot({ path: screenshotPath("desktop-ingestion.png"), fullPage: true });

  await page.locator('[data-view="question"]').click();
  await page.locator("#question-text").fill("Quel est le budget de maintenance 2027 ?");
  await page.locator("#ask").click();
  await page.locator(".answer-copy").waitFor({ timeout: 10_000 });
  await page.screenshot({ path: screenshotPath("desktop-question.png"), fullPage: true });

  await page.locator('[data-view="admin"]').click();
  await page.locator(".provider-card").first().waitFor();
  await page.screenshot({ path: screenshotPath("desktop-admin.png"), fullPage: true });
  while (await page.locator("#toast-region .toast button").count()) {
    await page.locator("#toast-region .toast button").first().click();
  }
  await page.locator('[data-admin-tab="access"]').click();
  await page.locator(".access-user-row").filter({ hasText: "Administrateur local" }).filter({ hasText: "Actif" }).waitFor();
  await page.locator(".access-grant-row").filter({ hasText: "Politiques internes" }).filter({ hasText: "Contenu autorisé" }).waitFor();
  await page.screenshot({ path: screenshotPath("desktop-access.png"), fullPage: true });
  await page.locator(".access-user-row").filter({ hasText: "Auditeur local" }).locator("[data-edit-identity]").click();
  await page.locator("#identity-dialog[open]").waitFor();
  await page.screenshot({ path: screenshotPath("desktop-identity-dialog.png"), fullPage: true });
  await page.locator('#identity-form button[value="cancel"]').first().click();
  await page.locator(".access-grant-row").filter({ hasText: "Compte suspendu" }).locator("[data-edit-grant]").click();
  await page.locator("#grant-dialog[open]").waitFor();
  await page.locator("#grant-content-export").check();
  await page.locator("#grant-request-justification").fill("Contrôle de conformité indépendant des archives réglementaires.");
  await page.screenshot({ path: screenshotPath("desktop-grant-dialog.png"), fullPage: true });
  await page.locator("#save-grant").click();
  await page.locator("#approval-queue:not([hidden])").waitFor({ timeout: 10_000 });
  await page.locator(".approval-separation").filter({ hasText: "Second valideur requis" }).waitFor();
  await page.screenshot({ path: screenshotPath("desktop-access-pending.png"), fullPage: true });
  const accessResponse = await page.request.get(`${baseUrl}/api/v1/admin/access-overview`, { headers: { "X-Dossier-User": "user_demo" } });
  const accessOverview = await accessResponse.json();
  const pendingApproval = accessOverview.pending_content_export_approvals.find((approval) => approval.grant_id === "grant_suspended_policy");
  if (!pendingApproval) {
    issues.push("pending content approval missing");
  } else {
    const decisionResponse = await page.request.post(`${baseUrl}/api/v1/admin/collection-grants/grant_suspended_policy/content-export-decisions`, {
      headers: { "X-Dossier-User": "user_auditor", "Content-Type": "application/json" },
      data: {
        expected_revision: pendingApproval.revision,
        decision: "reject",
        justification: "Le contenu intégral n’est pas nécessaire pour cette mission clôturée."
      }
    });
    if (decisionResponse.status() !== 200) issues.push(`content approval decision: ${decisionResponse.status()}`);
  }
  await page.reload({ waitUntil: "networkidle" });
  await page.locator('[data-view="admin"]').click();
  await page.locator('[data-admin-tab="access"]').click();
  await page.locator("#approval-queue").waitFor({ state: "hidden" });
  await page.locator(".access-grant-row").filter({ hasText: "Compte suspendu" }).filter({ hasText: "Métadonnées" }).waitFor();
  await page.locator('[data-admin-tab="policies"]').click();
  await page.locator("#storage-summary-title").filter({ hasText: "État durable actif" }).waitFor();
  await page.locator("#refresh-extraction").click();
  await page.locator("#admin-settings .setting-row")
    .filter({ hasText: "Moteur OCR" })
    .filter({ hasText: "FRA + ARA + ENG" })
    .waitFor({ timeout: 10_000 });
  await page.locator("#refresh-extraction:not([disabled])").waitFor();
  while (await page.locator("#toast-region .toast button").count()) {
    await page.locator("#toast-region .toast button").first().click();
  }
  await page.screenshot({ path: screenshotPath("desktop-policies.png"), fullPage: true });
  await page.locator('[data-admin-tab="audit"]').click();
  await page.locator("#make-audit").click();
  await page.locator("#audit-dialog[open]").waitFor();
  await page.locator("#audit-scope").selectOption("collection:col_policy");
  await page.locator("#audit-include-content").check();
  await page.locator("#audit-justification").fill("Contrôle réglementaire annuel par l’équipe conformité.");
  await page.screenshot({ path: screenshotPath("desktop-audit-dialog.png"), fullPage: true });
  await page.locator("#create-audit-package").click();
  await page.locator("#audit-dialog:not([open])").waitFor({ state: "attached", timeout: 10_000 });
  await page.locator(".audit-package-row").first().filter({ hasText: "contenu" }).waitFor({ timeout: 10_000 });
  await page.locator("[data-verify-audit]").first().click();
  await page.locator(".audit-package-status.valid").first().filter({ hasText: "Valide" }).waitFor({ timeout: 10_000 });
  while (await page.locator("#toast-region .toast button").count()) {
    await page.locator("#toast-region .toast button").first().click();
  }
  await page.screenshot({ path: screenshotPath("desktop-audit.png"), fullPage: true });

  const desktopLayout = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    visibleViews: [...document.querySelectorAll(".view")].filter((element) => getComputedStyle(element).display !== "none").length,
    providerCards: document.querySelectorAll(".provider-card").length,
    lucideIcons: document.querySelectorAll("svg.lucide").length,
    storageSummary: document.querySelector("#storage-summary-title").textContent,
    secretsOnDisk: [...document.querySelectorAll("#admin-settings .setting-row")]
      .find((element) => element.firstElementChild?.textContent === "Secrets sur disque")?.lastElementChild?.textContent,
    ocrRuntime: [...document.querySelectorAll("#admin-settings .setting-row")]
      .find((element) => element.firstElementChild?.textContent === "Moteur OCR")?.lastElementChild?.textContent,
    auditPackageRows: document.querySelectorAll(".audit-package-row").length,
    auditDownloadLinks: document.querySelectorAll('.audit-package-row a[href$="/download"]').length,
    accessUsers: document.querySelectorAll(".access-user-row").length,
    accessGrants: document.querySelectorAll(".access-grant-row").length,
    identityEditButtons: document.querySelectorAll("[data-edit-identity]").length,
    grantEditButtons: document.querySelectorAll("[data-edit-grant]").length,
    pendingApprovals: document.querySelectorAll(".approval-row").length,
    currentIdentity: document.querySelector("#current-user").getAttribute("aria-label")
  }));
  if (desktopLayout.scrollWidth > desktopLayout.width) issues.push(`desktop horizontal overflow: ${desktopLayout.scrollWidth} > ${desktopLayout.width}`);
  if (desktopLayout.visibleViews !== 1) issues.push(`desktop visible views: ${desktopLayout.visibleViews}`);
  if (desktopLayout.providerCards !== 3) issues.push(`provider cards: ${desktopLayout.providerCards}`);
  if (desktopLayout.lucideIcons < 20) issues.push(`lucide icons missing: ${desktopLayout.lucideIcons}`);
  if (desktopLayout.storageSummary !== "État durable actif") issues.push(`storage status: ${desktopLayout.storageSummary}`);
  if (desktopLayout.secretsOnDisk !== "Non") issues.push(`secrets persisted: ${desktopLayout.secretsOnDisk}`);
  if (!desktopLayout.ocrRuntime?.includes("FRA + ARA + ENG")) issues.push(`ocr runtime: ${desktopLayout.ocrRuntime}`);
  if (desktopLayout.auditPackageRows < 1) issues.push("audit package row missing");
  if (desktopLayout.auditDownloadLinks < 1) issues.push("verified audit download missing");
  if (desktopLayout.accessUsers < 4) issues.push(`access users: ${desktopLayout.accessUsers}`);
  if (desktopLayout.accessGrants < 5) issues.push(`access grants: ${desktopLayout.accessGrants}`);
  if (desktopLayout.identityEditButtons < 4) issues.push(`identity edit buttons: ${desktopLayout.identityEditButtons}`);
  if (desktopLayout.grantEditButtons < 5) issues.push(`grant edit buttons: ${desktopLayout.grantEditButtons}`);
  if (desktopLayout.pendingApprovals !== 0) issues.push(`pending approvals after decision: ${desktopLayout.pendingApprovals}`);
  if (!desktopLayout.currentIdentity?.includes("Administrateur local")) issues.push(`current identity: ${desktopLayout.currentIdentity}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-view="ingest"]').click();
  await page.screenshot({ path: screenshotPath("mobile-ingestion.png"), fullPage: true });
  await page.locator('[data-view="admin"]').click();
  await page.locator('[data-admin-tab="access"]').click();
  await page.screenshot({ path: screenshotPath("mobile-admin.png"), fullPage: true });
  await page.locator(".access-grant-row").filter({ hasText: "Compte suspendu" }).locator("[data-edit-grant]").click();
  await page.locator("#grant-dialog[open]").waitFor();
  await page.screenshot({ path: screenshotPath("mobile-grant-dialog.png"), fullPage: true });
  const mobileGrantDialog = await page.locator("#grant-dialog").evaluate((dialog) => {
    const bounds = dialog.getBoundingClientRect();
    return { left: bounds.left, right: bounds.right, width: window.innerWidth, scrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth };
  });
  if (mobileGrantDialog.left < 0 || mobileGrantDialog.right > mobileGrantDialog.width) issues.push(`mobile grant dialog outside viewport: ${JSON.stringify(mobileGrantDialog)}`);
  if (mobileGrantDialog.scrollWidth > mobileGrantDialog.clientWidth) issues.push(`mobile grant dialog overflow: ${mobileGrantDialog.scrollWidth} > ${mobileGrantDialog.clientWidth}`);
  await page.locator('#grant-form button[value="cancel"]').first().click();
  await page.locator('[data-admin-tab="audit"]').click();
  await page.locator("#make-audit").click();
  await page.locator("#audit-dialog[open]").waitFor();
  await page.screenshot({ path: screenshotPath("mobile-audit-dialog.png"), fullPage: true });

  const mobileDialog = await page.locator("#audit-dialog").evaluate((dialog) => {
    const bounds = dialog.getBoundingClientRect();
    return { left: bounds.left, right: bounds.right, width: window.innerWidth, scrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth };
  });
  if (mobileDialog.left < 0 || mobileDialog.right > mobileDialog.width) issues.push(`mobile audit dialog outside viewport: ${JSON.stringify(mobileDialog)}`);
  if (mobileDialog.scrollWidth > mobileDialog.clientWidth) issues.push(`mobile audit dialog overflow: ${mobileDialog.scrollWidth} > ${mobileDialog.clientWidth}`);
  await page.locator('#audit-form button[value="cancel"]').first().click();

  const mobileLayout = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    navBottom: document.querySelector(".sidebar").getBoundingClientRect().bottom,
    headerTop: document.querySelector(".app-header").getBoundingClientRect().top,
    visibleViews: [...document.querySelectorAll(".view")].filter((element) => getComputedStyle(element).display !== "none").length
  }));
  if (mobileLayout.scrollWidth > mobileLayout.width) issues.push(`mobile horizontal overflow: ${mobileLayout.scrollWidth} > ${mobileLayout.width}`);
  if (mobileLayout.headerTop < mobileLayout.navBottom - 1) issues.push("mobile navigation overlaps the application header");
  if (mobileLayout.visibleViews !== 1) issues.push(`mobile visible views: ${mobileLayout.visibleViews}`);

  console.log(JSON.stringify({ desktopLayout, mobileGrantDialog, mobileDialog, mobileLayout, issues }, null, 2));
  if (issues.length) process.exitCode = 1;
} finally {
  await browser.close();
}
