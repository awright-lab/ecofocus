import { createProvisioningWorker } from "./provisioning-worker.mjs";
import { createProvisioningBrowser } from "./provisioning-browser.mjs";
import { createWorkspaceGroupAdmin } from "./workspace-group-admin.mjs";
import { createWorkspaceGroupWorker } from "./workspace-group-worker.mjs";
import { inspectAuthenticatedWorkspaceGroupForm } from "./workspace-group-form-inspection.mjs";
import { activateViewer } from "./activate-viewer.mjs";
import { chromium } from "playwright";
import {
  createBrowserAuthenticator,
  readViewerSecrets,
  parseViewerSecrets,
} from "./login.mjs";
import { createSessionBroker } from "./session-broker.mjs";
import { createPilotService } from "./service.mjs";
import { createIngress } from "./ingress.mjs";
import { createPermissionWorker, viewerKey } from "./permission-worker.mjs";
import { createGroupUpdater } from "./group-updater.mjs";

function origin(name) {
  const url = new URL(process.env[name]);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(`Invalid ${name}`);
  return url.origin;
}
const gatewayOrigin = origin("DISPLAYR_GATEWAY_PUBLIC_ORIGIN");
const portalOrigin = origin("DISPLAYR_PORTAL_ORIGIN");
if (gatewayOrigin === portalOrigin)
  throw new Error("A separate gateway origin is required");
const callback = new URL(process.env.DISPLAYR_AUTHORIZATION_URL);
if (
  callback.origin !== portalOrigin ||
  callback.username ||
  callback.password ||
  callback.search ||
  callback.hash
)
  throw new Error("Authorization endpoint must belong to the portal");
const callbackSecret = process.env.DISPLAYR_AUTHORIZATION_SECRET;
if (!callbackSecret || callbackSecret.length < 32)
  throw new Error("Strong authorization secret required");
if (
  process.env.DISPLAYR_VIEWER_SECRETS_JSON &&
  process.env.DISPLAYR_VIEWER_SECRET_FILE
)
  throw new Error("Choose one viewer secret source");
const viewers = process.env.DISPLAYR_VIEWER_SECRETS_JSON
  ? parseViewerSecrets(process.env.DISPLAYR_VIEWER_SECRETS_JSON)
  : process.env.DISPLAYR_VIEWER_SECRET_FILE
    ? await readViewerSecrets(process.env.DISPLAYR_VIEWER_SECRET_FILE)
    : process.env.DISPLAYR_PROVISIONING_ENABLED === "true"
      ? new Map()
      : await readViewerSecrets(process.env.DISPLAYR_VIEWER_SECRET_FILE);
delete process.env.DISPLAYR_VIEWER_SECRETS_JSON;
if (!viewers.size && process.env.DISPLAYR_PROVISIONING_ENABLED !== "true")
  throw new Error("At least one viewer mapping required");
if (
  process.env.DISPLAYR_PROVISIONING_ENABLED === "true" &&
  (process.env.DISPLAYR_PERMISSION_SYNC_ENABLED !== "true" ||
    !process.env.DISPLAYR_SYNC_ADMIN_EMAIL ||
    !process.env.DISPLAYR_SYNC_ADMIN_PASSWORD)
)
  throw new Error(
    "Automatic provisioning requires administrator permission synchronization",
  );
const broker = createSessionBroker({
  authenticate: createBrowserAuthenticator({
    chromium,
    viewers,
    executablePath: process.env.DISPLAYR_CHROMIUM_PATH,
  }),
});
const service = createPilotService({
  gatewayOrigin,
  portalOrigin,
  controlSecret: process.env.DISPLAYR_CONTROL_SECRET,
  broker,
  assetOrigins: [
    "https://static-assets.prod.displayr.com",
    "https://displayrcors.displayr.com",
    "https://displayr-app-image.displayr.com",
    "https://widget-cdn.displayr.com",
  ],
  authorizeScope: async (scope) => {
    let response;
    try {
      response = await fetch(callback, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: {
          "Content-Type": "application/json",
          "X-Ecofocus-Gateway-Authorization": `Bearer ${callbackSecret}`,
          Authorization: `Bearer ${callbackSecret}`,
        },
        body: JSON.stringify({ ...scope, callbackSecret }),
      });
    } catch {
      console.error("[displayr-gateway] portal callback request failed");
      return null;
    }
    if (!response.ok) {
      const reportedReason = response.headers.get("x-ecofocus-callback-error");
      const knownReasons = [
        "CALLBACK_ORIGIN_PRESENT",
        "CALLBACK_SECRET_MISSING",
        "CALLBACK_SECRET_TOO_SHORT",
        "CALLBACK_AUTHORIZATION_MISSING",
        "CALLBACK_CREDENTIAL_MISMATCH",
      ];
      const reason = knownReasons.includes(reportedReason)
        ? reportedReason
        : "CALLBACK_REASON_UNAVAILABLE";
      console.warn("[displayr-gateway] portal callback rejected", {
        status: response.status,
        reason,
      });
      return null;
    }
    const decision = await response.json();
    if (
      !viewers.has(decision?.userId) ||
      (decision.viewerKey &&
        decision.viewerKey !== viewerKey(viewers.get(decision.userId).email))
    ) {
      console.warn("[displayr-gateway] viewer mapping missing");
      return null;
    }
    return decision;
  },
});
const gatewayPort = Number(process.env.DISPLAYR_GATEWAY_PORT || 4351);
const controlPort = Number(process.env.DISPLAYR_CONTROL_PORT || 4352);
const ingressPort = process.env.PORT ? Number(process.env.PORT) : null;
const ports = [
  gatewayPort,
  controlPort,
  ...(ingressPort === null ? [] : [ingressPort]),
];
if (
  !ports.every(
    (port) => Number.isInteger(port) && port > 1024 && port < 65536,
  ) ||
  new Set(ports).size !== ports.length
)
  throw new Error("Distinct unprivileged ports required");
const ingress =
  ingressPort === null ? null : createIngress({ service, gatewayOrigin });
const listen = (server, port, host = "127.0.0.1") =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
let permissionTimer;
async function close() {
  clearInterval(permissionTimer);
  if (ingress?.listening) {
    ingress.closeAllConnections();
    await new Promise((resolve) => ingress.close(resolve));
  }
  await service.close();
}
try {
  await listen(service.control, controlPort);
  await listen(service.gateway.server, gatewayPort);
  if (ingress) await listen(ingress, ingressPort, "0.0.0.0");
  console.log("Displayr pilot ready. Portal authorization is required.");
  if (process.env.DISPLAYR_PERMISSION_SYNC_ENABLED === "true") {
    const email = process.env.DISPLAYR_SYNC_ADMIN_EMAIL;
    const password = process.env.DISPLAYR_SYNC_ADMIN_PASSWORD;
    let updateGroups, provisioningBrowser, workspaceGroups;
    if (email && password) {
      if (
        [...viewers.values()].some(
          (viewer) => viewer.email === email.toLowerCase(),
        )
      )
        throw new Error("Administrator must not be a managed viewer");
      async function reportGroupFormInspection(report) {
        const endpoint = new URL("/api/internal/displayr/workspace-groups", portalOrigin);
        const secret = process.env.DISPLAYR_PERMISSION_SYNC_SECRET;
        const response = await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(12_000),
          headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
          body: JSON.stringify({ operation: "inspect_form", report }),
        });
        if (!response.ok) console.warn("[displayr-workspace-groups] Form inspection could not be collected");
      }
      let inspectedCompanyPage = false;
      const adminAuthenticate = createBrowserAuthenticator({
        chromium,
        viewers: new Map([["administrator", { email, password }]]),
        executablePath: process.env.DISPLAYR_CHROMIUM_PATH,
        adminCompanyId: process.env.DISPLAYR_SYNC_COMPANY_ID,
        inspectCompanyPage: async (session) => {
          if (inspectedCompanyPage) return;
          inspectedCompanyPage = true;
          const report = await inspectAuthenticatedWorkspaceGroupForm(session);
          await reportGroupFormInspection(report);
        },
      });
      const adminBroker = createSessionBroker({
        authenticate: adminAuthenticate,
      });
      void adminBroker.getCookies("administrator").then(async () => {
        const browser = createWorkspaceGroupAdmin({
          chromium,
          authenticateAdmin: () => adminBroker.getCookies("administrator"),
          withCompanySession: (action) => adminAuthenticate("administrator", action),
          companyId: process.env.DISPLAYR_SYNC_COMPANY_ID,
          executablePath: process.env.DISPLAYR_CHROMIUM_PATH,
        });
        const adapter = { directoryAvailable: false, groupReadbackVerified: false, checkedSubmissionMatched: false };
        await browser.withJob(async (job) => {
          const groups = await job.listGroups();
          adapter.directoryAvailable = true;
          const sample = groups.find(({ name }) =>
            !/^(?:administrators|create\/edit documents|view documents)$/i.test(name.trim()),
          );
          if (sample) adapter.groupReadbackVerified = Boolean(await job.readGroup(sample.id).catch(() => null));
          await job.createGroup({
            name: "EcoFocus form inspection example",
            notes: "EcoFocus portal workspace group d1d59622-9ef1-4c04-a4b4-e2bc5070d25a",
            authorizeSubmission: async () => {
              adapter.checkedSubmissionMatched = true;
              return false;
            },
          }).catch(() => {});
        }).catch(() => {});
        await reportGroupFormInspection({ stage: "adapter", adapter });
      }).catch(() =>
        console.warn("[displayr-workspace-groups] Authenticated form inspection unavailable"),
      );
      provisioningBrowser = createProvisioningBrowser({
        chromium,
        authenticateAdmin: () => adminBroker.getCookies("administrator"),
        companyId: process.env.DISPLAYR_SYNC_COMPANY_ID,
        executablePath: process.env.DISPLAYR_CHROMIUM_PATH,
      });
      updateGroups = createGroupUpdater({
        chromium,
        authenticateAdmin: () => adminBroker.getCookies("administrator"),
        companyId: process.env.DISPLAYR_SYNC_COMPANY_ID,
        executablePath: process.env.DISPLAYR_CHROMIUM_PATH,
      });
      const groupFormContract = process.env.DISPLAYR_WORKSPACE_GROUP_FORM_CONTRACT;
      if (groupFormContract) {
        try {
          const companyId = process.env.DISPLAYR_SYNC_COMPANY_ID;
          const browser = createWorkspaceGroupAdmin({
            chromium,
            authenticateAdmin: () => adminBroker.getCookies("administrator"),
            withCompanySession: (action) => adminAuthenticate("administrator", action),
            companyId,
            executablePath: process.env.DISPLAYR_CHROMIUM_PATH,
            contract: JSON.parse(groupFormContract),
          });
          workspaceGroups = createWorkspaceGroupWorker({
            endpoint: new URL("/api/internal/displayr/workspace-groups", portalOrigin).href,
            secret: process.env.DISPLAYR_PERMISSION_SYNC_SECRET,
            companyId,
            browser,
          });
        } catch {
          console.warn("[displayr-workspace-groups] Group form configuration unavailable");
        }
      }
    }
    delete process.env.DISPLAYR_SYNC_ADMIN_PASSWORD;
    const viewerIds = JSON.parse(
      process.env.DISPLAYR_SYNC_VIEWER_IDS_JSON || "{}",
    );
    const worker = createPermissionWorker({
      endpoint: new URL("/api/internal/displayr/permissions", portalOrigin)
        .href,
      secret: process.env.DISPLAYR_PERMISSION_SYNC_SECRET,
      viewers,
      updateGroups,
      viewerIds,
    });
    const provisioning =
      process.env.DISPLAYR_PROVISIONING_ENABLED === "true" &&
      provisioningBrowser
        ? createProvisioningWorker({
            endpoint: new URL(
              "/api/internal/displayr/provisioning",
              portalOrigin,
            ).href,
            secret: process.env.DISPLAYR_PERMISSION_SYNC_SECRET,
            viewers,
            viewerIds,
            broker,
            browser: provisioningBrowser,
            companyId: process.env.DISPLAYR_SYNC_COMPANY_ID,
            activate: ({ invitation, password, companyId }) =>
              activateViewer({
                chromium,
                link: invitation,
                password,
                companyId,
                executablePath: process.env.DISPLAYR_CHROMIUM_PATH,
              }),
            authenticateViewer: (credential) =>
              createBrowserAuthenticator({
                chromium,
                viewers: new Map([["provisioning", credential]]),
                executablePath: process.env.DISPLAYR_CHROMIUM_PATH,
              })("provisioning"),
            synchronize: () => worker.tick(),
          })
        : null;
    let ticking = false;
    const tick = async () => {
      if (ticking) return;
      ticking = true;
      try {
        if (provisioning)
          await provisioning
            .tick()
            .catch(() =>
              console.warn(
                "[displayr-provisioning] synchronization unavailable",
              ),
            );
        await worker
          .tick()
          .catch(() =>
            console.warn("[displayr-permissions] synchronization unavailable"),
          );
        if (workspaceGroups) {
          await workspaceGroups.tick().catch(() =>
            console.warn("[displayr-workspace-groups] synchronization unavailable"),
          );
        }
      } finally {
        ticking = false;
      }
    };
    permissionTimer = setInterval(tick, 30_000);
    permissionTimer.unref();
    void tick();
  }
} catch {
  await close();
  throw new Error("Pilot listeners could not start");
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, async () => {
    await close();
    process.exit(0);
  });
