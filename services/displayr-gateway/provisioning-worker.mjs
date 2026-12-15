import { advanceProvisioning } from "./provisioning-workflow.mjs";
import { installViewerCredentials } from "./viewer-credential-store.mjs";
export function createProvisioningWorker({
  endpoint,
  secret,
  viewers,
  viewerIds,
  broker,
  browser,
  inspectWorkspaceGroupForm,
  activate,
  authenticateViewer,
  synchronize,
  companyId,
  send = fetch,
}) {
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.pathname !== "/api/internal/displayr/provisioning" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    typeof secret !== "string" ||
    secret.length < 32
  )
    throw Error("Invalid provisioning configuration");
  const legacyIds = [...viewers.keys()],
    managedIds = new Set();
  const invitationInspections = new Map();
  const workspaceGroupFormProbes = new Map();
  let running = false;
  async function request(body) {
    const response = await send(url, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error("Provisioning request failed");
    return response.json();
  }
  async function refresh() {
    const { records } = await request({ operation: "credentials" });
    installViewerCredentials({
      viewers,
      viewerIds,
      broker,
      records,
      managedIds,
    });
  }
  return {
    async tick() {
      if (running) return;
      running = true;
      let job;
      try {
        await refresh();
        ({ job } = await request({
          operation: "claim",
          existingUserIds: legacyIds,
        }));
        if (!job) return;
        if (
          typeof job.userId !== "string" ||
          typeof job.leaseId !== "string" ||
          typeof job.credential?.email !== "string" ||
          typeof job.credential?.password !== "string"
        )
          throw Error("Invalid provisioning job");
        const call = (operation, extra = {}) =>
          request({
            operation,
            userId: job.userId,
            leaseId: job.leaseId,
            ...extra,
          });
        let invitationMissing = false;
        const result = await advanceProvisioning(job, {
          eligible: async () => (await call("eligible")).eligible === true,
          store: {
            ensureCredentials: async () => job.credential,
            credentials: async () => job.credential,
            transition: async (_, next) =>
              (await call("transition", next)).accepted === true,
            consumePermit: async (_, kind) =>
              (await call("permit", { kind })).accepted === true,
          },
          inspectAccount: browser.inspect,
          invite: (credential, authorizeSubmission) =>
            browser.invite({ ...credential, fullName: job.fullName }, authorizeSubmission),
          findInvitation: async () => {
            const invitation = await call("invitation");
            invitationMissing = invitation.status === "none";
            return invitation;
          },
          activate: (credential) => activate({ ...credential, companyId }),
          verifyLogin: async (credential) => {
            try {
              await authenticateViewer(credential);
              const account = await browser.inspect(credential.email);
              if (account.status !== "active") return false;
              return (
                (
                  await call("identity", {
                    displayrUserId: account.displayrUserId,
                  })
                ).accepted === true
              );
            } catch {
              return false;
            }
          },
          synchronize: async () => {
            await refresh();
            await synchronize();
            return { verified: false };
          },
        });
        if (result.reason === "invitation_preflight_failed" || result.reason === "invitation_outcome_unknown") {
          console.warn("[displayr-provisioning] invitation attempt needs review", { reason: result.reason });
        }
        // A separate permission worker stores authoritative readback. The server
        // rejects ready until that current revision is verified.
        if (result.reason === "permissions_pending")
          await call("transition", { stage: "ready" });
        if (
          result.status === "waiting" &&
          invitationMissing &&
          job.inspectInvitationForm === true
        ) {
          if (!invitationInspections.has(job.userId)) {
            const diagnostic = await browser.inspectInvitationSubmission({
              email: job.credential.email,
              fullName: job.fullName,
            }).catch(() => null);
            invitationInspections.set(job.userId, { diagnostic, reported: false });
            if (diagnostic) {
              console.info(
                "[displayr-provisioning] invitation form inspected",
                JSON.stringify(diagnostic),
              );
            } else {
              console.warn("[displayr-provisioning] invitation form inspection unavailable");
            }
          }
          const inspection = invitationInspections.get(job.userId);
          if (inspection.diagnostic && !inspection.reported) {
            const collection = await call("invitation_inspection", {
              report: inspection.diagnostic,
            }).catch(() => null);
            inspection.reported = collection?.accepted === true;
            if (!inspection.reported) {
              console.warn("[displayr-provisioning] invitation form inspection report unavailable");
            }
          }
          if (inspectWorkspaceGroupForm) {
            if (!workspaceGroupFormProbes.has(job.userId)) {
              const report = await inspectWorkspaceGroupForm().catch(() => null);
              workspaceGroupFormProbes.set(job.userId, { report, reported: false });
              if (report) console.info("[displayr-provisioning] workspace group form probed", JSON.stringify(report));
              else console.warn("[displayr-provisioning] workspace group form probe unavailable");
            }
            const probe = workspaceGroupFormProbes.get(job.userId);
            if (probe.report && !probe.reported) {
              const collection = await call("workspace_group_form_probe", { report: probe.report }).catch(() => null);
              probe.reported = collection?.accepted === true;
              if (!probe.reported) console.warn("[displayr-provisioning] workspace group form probe report unavailable");
            }
          }
        }
        return { status: result.status };
      } finally {
        if (job)
          await request({
            operation: "release",
            userId: job.userId,
            leaseId: job.leaseId,
          }).catch(() => {});
        running = false;
      }
    },
  };
}
