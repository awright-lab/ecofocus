const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const DISPLAYR_ID = /^[1-9][0-9]{0,15}$/;
const NAME_LIMIT = 200;

function isText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizedName(name) {
  return name.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function availableGroupName(workspaceName, groups, reservedNames) {
  const unavailable = new Set([
    ...groups.map(({ name }) => normalizedName(name)),
    ...reservedNames.map(normalizedName),
  ]);
  const base = workspaceName.replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/gu, " ");
  if (!base) throw new Error("Invalid workspace group name");
  for (let version = 1; ; version += 1) {
    const suffix = version === 1 ? "" : ` v${version}`;
    const prefix = base
      .slice(0, NAME_LIMIT - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    const name = prefix + suffix;
    if (!unavailable.has(normalizedName(name))) return name;
  }
}

async function listVerifiedGroups(browser) {
  const groups = await browser.listGroups();
  if (
    !Array.isArray(groups) ||
    groups.some(
      (group) =>
        typeof group?.id !== "string" ||
        !DISPLAYR_ID.test(group.id) ||
        !isText(group.name),
    ) ||
    new Set(groups.map(({ id }) => id)).size !== groups.length
  ) {
    throw new Error("Invalid Displayr workspace group directory");
  }
  return groups;
}

export function createWorkspaceGroupWorker({
  endpoint,
  secret,
  companyId,
  browser,
  send = fetch,
}) {
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.pathname !== "/api/internal/displayr/workspace-groups" ||
    url.href !== url.origin + url.pathname ||
    typeof secret !== "string" ||
    secret.length < 32 ||
    typeof companyId !== "string" ||
    !DISPLAYR_ID.test(companyId)
  ) {
    throw new Error("Invalid Displayr workspace group worker configuration");
  }

  let running = false;

  async function request(body) {
    const response = await send(url, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error("Displayr workspace group worker request failed");
    return response.json();
  }

  return {
    async tick() {
      if (running) return;
      running = true;
      let call;
      try {
        const { job } = await request({ operation: "claim" });
        if (job === null) return;
        if (
          !isText(job?.workspaceId) ||
          job.workspaceId.length > 160 ||
          !isText(job.workspaceName) ||
          job.displayrCompanyId !== companyId ||
          typeof job.ownerMarker !== "string" ||
          !UUID.test(job.ownerMarker) ||
          typeof job.leaseId !== "string" ||
          !UUID.test(job.leaseId) ||
          typeof job.createAttempted !== "boolean" ||
          (job.createAttempted ? !isText(job.reservedName) : job.reservedName != null) ||
          !Array.isArray(job.reservedNames) || job.reservedNames.some((name) => !isText(name))
        ) {
          throw new Error("Invalid Displayr workspace group job");
        }

        call = (operation, extra = {}) => request({
          operation,
          workspaceId: job.workspaceId,
          leaseId: job.leaseId,
          ...extra,
        });
        const notes = `EcoFocus portal workspace group ${job.ownerMarker}`;
        let groups = await listVerifiedGroups(browser);
        let groupName = job.reservedName;

        if (!job.createAttempted) {
          groupName = availableGroupName(job.workspaceName, groups, job.reservedNames);
          let authorizationRequested = false;
          let permitGranted = false;
          try {
            await browser.createGroup({
              name: groupName,
              notes,
              authorizeSubmission: async () => {
                if (authorizationRequested) return false;
                authorizationRequested = true;
                const result = await call("permit", { groupName });
                permitGranted = result.accepted === true;
                return permitGranted;
              },
            });
          } catch (error) {
            if (!authorizationRequested && error?.code === "group_form_unavailable") {
              return await call("finish", { reason: "group_form_unavailable" });
            }
            // If the permit was spent, a later lease reconciles the reserved name.
            return;
          }
          if (!permitGranted) return;
          groups = await listVerifiedGroups(browser);
        }

        const normalizedGroupName = normalizedName(groupName);
        const matches = groups.filter(({ name }) => normalizedName(name) === normalizedGroupName);
        if (!matches.length) return;
        if (matches.length > 1) {
          return await call("finish", { reason: "group_ownership_unconfirmed" });
        }

        const group = await browser.readGroup(matches[0].id);
        if (
          group?.id !== matches[0].id ||
          !isText(group.name) ||
          normalizedName(group.name) !== normalizedGroupName ||
          group.notes !== notes ||
          group.exploreEnabled !== false ||
          group.membersCount !== 0
        ) {
          return await call("finish", { reason: "group_ownership_unconfirmed" });
        }

        return await call("finish", { groupId: group.id, reason: null });
      } finally {
        if (call) await call("release").catch(() => {});
        running = false;
      }
    },
  };
}
