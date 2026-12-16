import { advanceProvisioning } from "./provisioning-workflow.mjs";
import { installViewerCredentials } from "./viewer-credential-store.mjs";
export function createProvisioningWorker({
  endpoint,
  secret,
  viewers,
  viewerIds,
  broker,
  browser,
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
        const repair = job.invitationRepair;
        if (repair !== undefined && (!repair || job.stage !== "invitation_pending" ||
          job.invitationAttempted !== true || job.invitationRetryRequested !== true ||
          typeof repair.groupId !== "string" || !/^[1-9]\d{0,15}$/.test(repair.groupId) ||
          typeof repair.revision !== "string" || !/^[a-f0-9]{64}$/.test(repair.revision))) {
          throw Error("Invalid invitation recovery approval");
        }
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
              (await call("permit", repair && kind === "invite_retry"
                ? { kind: "invite_repair", groupId: repair.groupId, revision: repair.revision }
                : { kind })).accepted === true,
          },
          inspectAccount: browser.inspect,
          invite: (credential, authorizeSubmission) => browser.invite({
            ...credential,
            fullName: job.fullName,
            ...(repair ? { approvedGroupId: repair.groupId } : {}),
          }, authorizeSubmission),
          findInvitation: async () => {
            try {
              const invitation = await call("invitation");
              invitationMissing = invitation.status === "none";
              return invitation;
            } catch (error) {
              if (job.inspectInvitationForm === true) {
                console.warn("[displayr-provisioning] traced invitation mailbox lookup unavailable");
              }
              throw error;
            }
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
          const {
            invitationInspectionGroupId: groupId,
            invitationInspectionRevision: revision,
          } = job;
          let cached = invitationInspections.get(job.userId);
          if (!cached || cached.groupId !== groupId || cached.revision !== revision) {
            const variants = typeof groupId === "string" && /^[1-9]\d{0,15}$/.test(groupId)
              ? [{ variant: "empty_group" }, { variant: "verified_group", groupId }]
              : [{}];
            const inspections = [];
            for (const { groupId: selectedGroupId, variant } of variants) {
              const diagnostic = await browser.inspectInvitationSubmission({
                email: job.credential.email,
                fullName: job.fullName,
                ...(selectedGroupId ? { groupId: selectedGroupId } : {}),
              }).catch(() => null);
              inspections.push({
                diagnostic,
                variant,
                groupId: selectedGroupId,
                reported: false,
              });
              if (diagnostic) {
                console.info(
                  "[displayr-provisioning] invitation form inspected",
                  JSON.stringify(variant ? { ...diagnostic, variant } : diagnostic),
                );
              } else {
                console.warn("[displayr-provisioning] invitation form inspection unavailable");
              }
            }
            cached = { groupId, revision, inspections };
            invitationInspections.set(job.userId, cached);
          }
          for (const inspection of cached.inspections) {
            if (!inspection.diagnostic || inspection.reported) continue;
            const collection = await call("invitation_inspection", {
              report: inspection.diagnostic,
              ...(inspection.variant ? { variant: inspection.variant } : {}),
              ...(inspection.groupId ? { groupId: inspection.groupId, revision } : {}),
            }).catch(() => null);
            inspection.reported = collection?.accepted === true;
            if (!inspection.reported) {
              console.warn("[displayr-provisioning] invitation form inspection report unavailable");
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
