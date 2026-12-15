import { companyDirectoryUrl } from "./account-directory.mjs";

const origin = "https://app.displayr.com";
const numericId = /^[1-9][0-9]{0,15}$/;
const ownerNotes = /^EcoFocus portal workspace group [a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/;
const newGroupLabel = /^\+?\s*new (?:user )?group$/i;
const timeout = 12_000;
const staticOrigins = new Set([
  origin,
  "https://static-assets.prod.displayr.com",
  "https://displayr-app-image.displayr.com",
  "https://widget-cdn.displayr.com",
]);
const staticTypes = {
  script: [/\.(?:js|mjs)$/i, /^(?:(?:application|text)\/(?:x-)?javascript)\b/i],
  stylesheet: [/\.css$/i, /^text\/css\b/i],
  image: [/\.(?:svg|png|jpe?g|gif|webp|avif|ico)$/i, /^image\//i],
  font: [/\.(?:woff2?|ttf|otf)$/i, /^(?:font\/|application\/(?:x-)?(?:font-|octet-stream))/i],
};
const displayrGroupForm = {
  groupPath: "/Group",
  groupIdParameter: "group_id",
  groupCompanyInUrl: true,
  newGroupPath: "/Group",
  newGroupCompanyInUrl: true,
  createPath: "/Group/AjaxNewGroup",
  createCompanyInUrl: false,
  selectors: {
    name: "#group_title",
    notes: "#group_notes",
    explore: "#chkCanExplore",
    save: '#group-form button[data-testid="group-save-button"]',
    members: "#members-table-container",
    memberRow: '[id^="btnRemoveMember-"]',
  },
  payload: {
    company: "company_id",
    name: "txtName",
    notes: "txtNotes",
    explore: "chkCanExplore",
    exploreOn: ["true"],
  },
};

function formUnavailable() {
  const error = new Error("Displayr workspace group form unavailable");
  error.code = "group_form_unavailable";
  return error;
}

function normalizeName(value) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function livePath(path) {
  return typeof path === "string" &&
    /^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\/?$/i.test(path) &&
    !/\b(?:delete|remove|resetpassword|logout)\b/i.test(path);
}

function staticType(request, url) {
  const kind = request.resourceType();
  const rule = staticTypes[kind];
  const bundle = ["script", "stylesheet"].includes(kind) &&
    /^\/(?:bundles(?:\/[a-z0-9_-]+)+|content\/css)$/i.test(url.pathname);
  if (
    request.method() !== "GET" ||
    !rule ||
    !staticOrigins.has(url.origin) ||
    url.username ||
    url.password ||
    !/^\/[a-z0-9_./@-]{1,320}$/i.test(url.pathname) ||
    (!rule[0].test(url.pathname) && !bundle) ||
    (url.origin === origin &&
      !/^\/(?:scripts?|css|js|content|assets?|static|bundles|dist|build|images?|img|fonts?|lib|resources|vendor)(?:\/|$)/i.test(url.pathname)) ||
    ![...url.searchParams].every(([key, value]) =>
      /^(?:v|ver|version|hash|rev|cache|cachebust|t|ts|cb|_)$/i.test(key) && /^[a-z0-9_.-]{1,128}$/i.test(value)
    )
  ) return null;
  return rule[1];
}

async function matchesPayload(request, fields, tokenFields) {
  const contentType = request.headers()["content-type"] || "";
  const mediaType = contentType.split(";")[0].trim().toLowerCase();
  const body = request.postDataBuffer();
  if (!body || body.length > 16_384 ||
    !["application/x-www-form-urlencoded", "multipart/form-data"].includes(mediaType)) return false;
  const form = await new Request(request.url(), {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  }).formData().catch(() => null);
  if (!form || [...form.keys()].some((key) => !fields.has(key) && !tokenFields.has(key))) return false;
  return [...fields].every(([name, expected]) => {
    const actual = form.getAll(name);
    return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
  }) && [...tokenFields].every((name) => {
    const values = form.getAll(name);
    return values.length === 1 && typeof values[0] === "string" && Boolean(values[0].trim());
  });
}

export function createWorkspaceGroupAdmin({
  chromium,
  authenticateAdmin,
  withCompanySession,
  companyId,
  executablePath,
  contract = displayrGroupForm,
}) {
  const directoryUrl = companyDirectoryUrl(companyId);
  const groupPath = contract?.groupPath;
  const groupIdParameter = contract?.groupIdParameter;
  const selectors = contract?.selectors;
  const payload = contract?.payload;
  const builtInContract = contract === displayrGroupForm;
  if (
    (withCompanySession != null && typeof withCompanySession !== "function") ||
    !livePath(groupPath) ||
    !livePath(contract?.newGroupPath) ||
    !livePath(contract?.createPath) ||
    typeof groupIdParameter !== "string" ||
    !/^[a-z][a-z0-9_]{0,63}$/i.test(groupIdParameter) ||
    groupIdParameter === "company_id" ||
    !["groupCompanyInUrl", "newGroupCompanyInUrl", "createCompanyInUrl"].every((key) => typeof contract[key] === "boolean") ||
    ((!contract.groupCompanyInUrl || !contract.newGroupCompanyInUrl) && !selectors?.company) ||
    !["name", "notes", "explore", "save"].every((key) => typeof selectors?.[key] === "string" && selectors[key]) ||
    ((selectors.members != null || selectors.memberRow != null) &&
      !["members", "memberRow"].every((key) => typeof selectors[key] === "string" && selectors[key])) ||
    (!contract.createCompanyInUrl && !payload?.company) ||
    !payload?.name || !payload?.notes || !payload?.explore ||
    !Array.isArray(payload.exploreOn) || !payload.exploreOn.length ||
    payload.exploreOn.some((value) => typeof value !== "string")
  ) throw new Error("Invalid Displayr workspace group contract");
  const fixedFields = new Map(Object.entries(payload.fields || {}));
  const boundFields = [payload.company, payload.name, payload.notes, payload.explore].filter(Boolean);
  const tokenFields = new Set(payload.tokenFields || []);
  if (
    [...fixedFields.values()].some((values) =>
      !Array.isArray(values) || values.some((value) => typeof value !== "string")
    ) ||
    [...boundFields, ...fixedFields.keys(), ...tokenFields].some((name) => typeof name !== "string" || !name) ||
    new Set([...boundFields, ...fixedFields.keys(), ...tokenFields]).size !== boundFields.length + fixedFields.size + tokenFields.size
  ) throw new Error("Invalid Displayr workspace group payload contract");

  function pageUrl(path, includeCompany) {
    const url = new URL(path, origin);
    if (includeCompany) url.searchParams.set("company_id", companyId);
    return url;
  }
  const postUrl = pageUrl(contract.createPath, contract.createCompanyInUrl).href;

  async function openSession({ page, context }, directoryLoaded) {
    page.setDefaultTimeout(timeout);
    let allowedNavigation;
    let write;
    await context.route("**/*", async (route) => {
      const request = route.request();
      try {
        const url = new URL(request.url());
        if (["GET", "HEAD"].includes(request.method()) && url.href === allowedNavigation &&
          request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout });
          if (response.ok()) return await route.fulfill({ response });
        }
        const staticContentType = staticType(request, url);
        if (staticContentType) {
          const headers = url.origin === origin
            ? request.headers()
            : { ...request.headers(), cookie: "", authorization: "", referer: origin };
          const response = await route.fetch({ headers, maxRedirects: 0, maxRetries: 0, timeout });
          if (response.ok() && staticContentType.test(response.headers()["content-type"] ?? "")) {
            return await route.fulfill({ response });
          }
        }
        if (write && !write.closed && !write.observed && request.method() === "POST" &&
          url.href === postUrl && page.url() === write.source &&
          request.frame() === page.mainFrame()) {
          write.observed = true;
          try {
            if (!await matchesPayload(request, write.fields, tokenFields)) {
              write.result.resolve("form");
            } else if (await write.authorizeSubmission() === true && !write.closed) {
              // Follow no redirects and never retry the vendor submission.
              const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout });
              if (response.ok()) {
                const navigation = request.isNavigationRequest() ? page.waitForEvent("framenavigated", {
                  predicate: (frame) => frame === page.mainFrame() && frame.url() === postUrl,
                  timeout,
                }).then(() => true, () => false) : null;
                await route.fulfill({ response });
                write.result.resolve(!navigation || await navigation ? "accepted" : "uncertain");
                return;
              }
              write.result.resolve("uncertain");
            } else {
              write.result.resolve("denied");
            }
          } catch {
            write.result.resolve("uncertain");
          }
        }
      } catch {
        // Only the verified routes and observed write may proceed.
      }
      await route.abort().catch(() => {});
    });

    await context.routeWebSocket("**/*", (socket) => socket.close());

    async function open(url) {
      directoryLoaded = false;
      allowedNavigation = url;
      try {
        const response = await page.goto(url, { waitUntil: "load", timeout });
        if (!response?.ok() || page.url() !== url) throw new Error("Displayr page unavailable");
      } finally {
        allowedNavigation = null;
      }
    }

    async function openDirectory() {
      if (!directoryLoaded || page.url() !== directoryUrl) {
        await open(directoryUrl);
        directoryLoaded = true;
      }
    }

    async function readJson(path, parameters) {
      const url = new URL(path, origin);
      url.search = new URLSearchParams(parameters).toString();
      const response = await context.request.get(url.href, {
        maxRedirects: 0,
        maxRetries: 0,
        timeout,
        headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
      });
      if (!response.ok() || response.url() !== url.href ||
        !/^application\/json\s*(?:;|$)/i.test(response.headers()["content-type"] ?? "")) {
        throw new Error("Displayr workspace group readback unavailable");
      }
      return response.json();
    }

    return {
      page,
      open,
      openDirectory,
      readJson,
      arm(candidate) {
        if (write) throw formUnavailable();
        write = candidate;
        return () => { candidate.closed = true; };
      },
    };
  }

  async function withAdmin(action) {
    let browser;
    try {
      if (withCompanySession) {
        return await withCompanySession(async ({ page, context, companyId: authenticatedCompanyId }) => {
          if (authenticatedCompanyId !== companyId || page.url() !== directoryUrl || page.context() !== context ||
            context.pages().length !== 1 || context.serviceWorkers().length) {
            throw new Error("Unverified Displayr company session");
          }
          return action(await openSession({ page, context }, true));
        });
      }
      const cookies = await authenticateAdmin();
      browser = await chromium.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {}),
      });
      const context = await browser.newContext({ serviceWorkers: "block" });
      await context.addCookies(cookies.map((cookie) => ({
        ...cookie,
        expires: cookie.expires ? cookie.expires / 1000 : -1,
      })));
      const page = await context.newPage();
      return await action(await openSession({ page, context }, false));
    } catch (error) {
      if (error?.code === "group_form_unavailable") throw formUnavailable();
      throw new Error("Displayr workspace group browser unavailable");
    } finally {
      await browser?.close().catch(() => {});
    }
  }

  async function directory({ page, openDirectory }) {
    await openDirectory();
    await page.getByRole("link", { name: newGroupLabel }).first().waitFor({ state: "visible", timeout });
    const data = await page.evaluate(({ groupPath, groupIdParameter, selectors, newGroupPath, newGroupLabel }) => {
      const parse = (link) => new URL(link.href, document.baseURI);
      const visible = (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible";
      const matchesLabel = new RegExp(newGroupLabel, "i");
      const tables = [...document.querySelectorAll(selectors.groupTable || "table")]
        .filter((table) => table instanceof HTMLTableElement && visible(table) &&
          [...table.querySelectorAll("a[href]")].some((link) => new URL(link.href).pathname === groupPath &&
            new URL(link.href).searchParams.has(groupIdParameter))
        );
      const controls = [...document.querySelectorAll("a[href]")].filter((link) =>
        visible(link) && matchesLabel.test(link.textContent.trim()) && parse(link).pathname === newGroupPath
      );
      if (tables.length !== 1 || controls.length !== 1) return null;
      const table = tables[0];
      const wrapper = table.closest(".dataTables_wrapper, .dt-container") || table.parentElement;
      const pagination = ".dataTables_paginate, .dt-paging, .pagination, [aria-label*='pagination' i], a[rel='next'], input[type='search']";
      if (wrapper && [...wrapper.querySelectorAll(pagination)].some(visible)) return null;
      const [header, ...rows] = [...table.rows];
      if (!header || header.cells[0]?.tagName !== "TH" ||
        header.cells[0].textContent.trim().toLowerCase() !== "name") return null;
      const groups = [];
      for (const row of rows) {
        const cell = row.cells[0];
        if (cell?.tagName !== "TD") return null;
        const links = [...cell.querySelectorAll("a[href]")];
        if (links.length !== 1 || !links[0].textContent.trim()) return null;
        groups.push({ href: parse(links[0]).href, name: links[0].textContent.trim() });
      }
      return { groups, createHref: parse(controls[0]).href };
    }, { groupPath, groupIdParameter, selectors, newGroupPath: contract.newGroupPath, newGroupLabel: newGroupLabel.source });
    if (!data) throw new Error("Displayr workspace group directory unavailable");

    const expectedNewGroup = pageUrl(contract.newGroupPath, contract.newGroupCompanyInUrl);
    if (data.createHref !== expectedNewGroup.href) throw new Error("Displayr create group link unavailable");
    const ids = new Set();
    const names = new Set();
    const groups = data.groups.map(({ href, name }) => {
      const link = new URL(href);
      const id = link.searchParams.get(groupIdParameter);
      const keys = [groupIdParameter, ...(contract.groupCompanyInUrl ? ["company_id"] : [])];
      if (!id || !numericId.test(id) || ids.has(id) || link.origin !== origin ||
        link.pathname !== groupPath || link.hash || link.username || link.password ||
        [...link.searchParams.keys()].length !== keys.length ||
        !keys.every((key) => link.searchParams.getAll(key).length === 1) ||
        (contract.groupCompanyInUrl && link.searchParams.get("company_id") !== companyId)) {
        throw new Error("Unverified Displayr workspace group link");
      }
      ids.add(id);
      names.add(normalizeName(name));
      return { id, name };
    });
    if (!["administrators", "create/edit documents", "view documents"].every((name) => names.has(name))) {
      throw new Error("Incomplete Displayr workspace group directory");
    }
    return { groups, createHref: data.createHref };
  }

  async function inspectForm(page) {
    return page.evaluate(({ selectors, companyId }) => {
      const unique = (selector) => {
        const nodes = selector ? [...document.querySelectorAll(selector)] : [];
        return nodes.length === 1 ? nodes[0] : null;
      };
      const name = unique(selectors.name);
      const notes = unique(selectors.notes);
      const explore = unique(selectors.explore);
      const company = unique(selectors.company);
      const memberSections = selectors.members ? [...document.querySelectorAll(selectors.members)] : [];
      const [members] = memberSections;
      if (
        !(name instanceof HTMLInputElement) || name.type !== "text" ||
        (!(notes instanceof HTMLTextAreaElement) && !(notes instanceof HTMLInputElement && notes.type === "text")) ||
        !(explore instanceof HTMLInputElement) || explore.type !== "checkbox" ||
        (selectors.company && company?.value !== companyId) ||
        memberSections.length > 1 ||
        members?.querySelector(".dataTables_paginate, .dt-paging, .pagination, [aria-label*='pagination' i], a[rel='next']")
      ) return null;
      return {
        name: name.value,
        notes: notes.value,
        exploreEnabled: explore.checked,
        membersCount: members?.querySelectorAll(selectors.memberRow).length ?? 0,
      };
    }, { selectors, companyId });
  }

  async function listGroups(session) {
    return (await directory(session)).groups;
  }

  async function readGroup(session, groupId) {
    if (typeof groupId !== "string" || !numericId.test(groupId)) throw new Error("Invalid Displayr group");
    const { groups } = await directory(session);
    const match = groups.find(({ id }) => id === groupId);
    if (!match) throw new Error("Displayr group disappeared");
    const [details, membership] = await Promise.all([
      session.readJson("/Group/GetGroupDetails", { company_id: companyId, group_id: groupId }),
      session.readJson("/Group/AjaxGetGroupMembers", { group_id: groupId }),
    ]);
    if (typeof details?.Name !== "string" || normalizeName(details.Name) !== normalizeName(match.name) ||
      (typeof details.Notes !== "string" && details.Notes !== null) ||
      typeof details.CanExplore !== "boolean" || !Array.isArray(membership?.members)) {
      throw new Error("Displayr workspace group readback unavailable");
    }
    return {
      id: groupId,
      name: details.Name,
      notes: details.Notes ?? "",
      exploreEnabled: details.CanExplore,
      membersCount: membership.members.length,
    };
  }

  async function createGroup(session, { name, notes, authorizeSubmission }) {
    if (typeof name !== "string" || !name || name !== name.trim() || name.length > 200 ||
      typeof notes !== "string" || !ownerNotes.test(notes) || typeof authorizeSubmission !== "function") {
      throw new Error("Invalid Displayr group creation inputs");
    }
    const { groups, createHref } = await directory(session);
    if (groups.some((group) => normalizeName(group.name) === normalizeName(name))) {
      throw new Error("Displayr group name already taken");
    }
    await session.open(createHref);
    const { page } = session;
    const before = await inspectForm(page);
    const save = page.locator(selectors.save);
    if (!before || before.name.trim() || before.notes.trim() || before.membersCount !== 0 ||
      await save.count() !== 1 || !await save.isVisible()) throw formUnavailable();
    await page.locator(selectors.name).fill(name);
    await page.locator(selectors.notes).fill(notes);
    const explore = page.locator(selectors.explore);
    if (builtInContract) {
      await explore.evaluate((checkbox) => { if (!checkbox.checked) checkbox.click(); });
    } else {
      await explore.check();
    }
    const prepared = await inspectForm(page);
    if (page.url() !== createHref || !prepared || prepared.name !== name || prepared.notes !== notes ||
      !prepared.exploreEnabled || prepared.membersCount !== 0 || (builtInContract && !await save.isEnabled())) {
      throw formUnavailable();
    }

    const fields = new Map(fixedFields);
    if (payload.company) fields.set(payload.company, [companyId]);
    fields.set(payload.name, [name]);
    fields.set(payload.notes, [notes]);
    fields.set(payload.explore, payload.exploreOn);
    const result = Promise.withResolvers();
    const disarm = session.arm({ source: createHref, fields, authorizeSubmission, result });
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => resolve("uncertain"), 33_000);
      timer.unref();
    });
    try {
      if (builtInContract) {
        // The built-in form's request is verified independently of its Save handler.
        const body = [...fields].flatMap(([key, values]) => values.map((value) => [key, value]));
        const dispatched = await page.evaluate(({ source, endpoint, body }) => {
          if (location.href !== source) return false;
          void fetch(endpoint, {
            method: "POST",
            mode: "same-origin",
            credentials: "same-origin",
            redirect: "error",
            headers: { "X-Requested-With": "XMLHttpRequest" },
            body: new URLSearchParams(body),
          }).catch(() => {});
          return true;
        }, { source: createHref, endpoint: postUrl, body });
        if (!dispatched) throw formUnavailable();
      } else {
        await save.click({ noWaitAfter: true });
      }
      const outcome = await Promise.race([result.promise, deadline]);
      if (outcome === "form") throw formUnavailable();
      if (outcome !== "accepted") throw new Error("Displayr workspace group creation unconfirmed");
    } finally {
      clearTimeout(timer);
      disarm();
    }
  }

  return {
    withJob: (action) => withAdmin((session) => action({
      listGroups: () => listGroups(session),
      readGroup: (groupId) => readGroup(session, groupId),
      createGroup: (input) => createGroup(session, input),
    })),
    listGroups: () => withAdmin(listGroups),
    readGroup: (groupId) => withAdmin((session) => readGroup(session, groupId)),
    createGroup: (input) => withAdmin((session) => createGroup(session, input)),
  };
}
