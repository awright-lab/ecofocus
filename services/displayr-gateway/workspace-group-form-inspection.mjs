import { companyDirectoryUrl, isCompanyDirectory } from "./account-directory.mjs";

const origin = "https://app.displayr.com";
const timeout = 12_000;
const navigationAssetLimit = 192;
const draftName = "EcoFocus form inspection example";
const draftNotes = "Unsubmitted example for form inspection";
const identifier = /^(?!.*[0-9]{3})[A-Za-z_][A-Za-z0-9_.\[\]-]{0,63}$/;
const fieldWord = /(?:company|group|name|note|explor|csrf|xsrf|forgery|verificationtoken|member|role|permission|user|description|access|id|save|submit|cancel|hidden|type|tab|mode|action)/i;
const scopeKey = /^(?:company_?id|txtcompanyid|company)$/i;
const groupIdKey = /^(?:id|group_?id|user_?group_?id)$/i;
const tokenKey = /(?:csrf|xsrf|forgery|verification|token|secret|password|session|cookie)/i;
const fixedValue = new Set(["", "0", "1", "true", "false", "True", "False", "on", "off", 0, 1, true, false]);
const groupPath = /^\/(?:Group|UserGroup|MyAccount|Company)(?:\/(?:(?:Ajax)?(?:New|Add|Create|Edit|Update|Save)(?:User)?Group|(?:Ajax)?(?:New|Add|Create|Edit|Update|Save)|Groups?))?\/?$/i;
const staticMedia = {
  script: [/\.(?:js|mjs)$/i, /^(?:application|text)\/(?:x-)?(?:java|ecma)script\b/i],
  stylesheet: [/\.css$/i, /^text\/css\b/i],
  font: [/\.(?:woff2?|ttf|otf)$/i, /^(?:font\/|application\/(?:x-)?(?:font-|octet-stream))/i],
  image: [/\.(?:svg|png|jpe?g|gif|webp|avif|ico)$/i, /^image\//i],
};
const staticOrigins = new Set([
  origin, "https://static-assets.prod.displayr.com", "https://displayr-app-image.displayr.com", "https://widget-cdn.displayr.com",
]);

function staticResponseType(request, url) {
  const resource = request.resourceType();
  const media = staticMedia[resource];
  const bundle = ["script", "stylesheet"].includes(resource) && /^\/(?:bundles(?:\/[a-z0-9_-]+)+|content\/css)$/i.test(url.pathname);
  if (request.method() !== "GET" || !media || !staticOrigins.has(url.origin) || url.username || url.password ||
    !/^\/[a-z0-9_./@-]{1,320}$/i.test(url.pathname) || (!media[0].test(url.pathname) && !bundle) ||
    ![...url.searchParams].every(([key, value]) => /^(?:v|ver|version|hash|rev|cache|cachebust|t|ts|cb|_)$/i.test(key) && /^[a-z0-9_.-]{1,128}$/i.test(value))) return null;
  return media[1];
}

function routeShape(url) {
  return url.origin === origin && !url.username && !url.password && groupPath.test(url.pathname) ? {
    path: url.pathname,
    parameterNames: [...new Set([...url.searchParams.keys()].filter((key) => identifier.test(key) && fieldWord.test(key)))].sort().slice(0, 12),
  } : null;
}

async function submissionShape(request, companyId) {
  const url = new URL(request.url());
  const route = routeShape(url);
  if (!route) return null;
  const method = ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method()) ? request.method() : "OTHER";
  const contentType = request.headers()["content-type"] ?? "";
  const media = contentType.split(";")[0].trim().toLowerCase();
  let encoding = "other";
  let fields = [];
  if (method === "GET") fields = [...url.searchParams];
  else {
    const body = request.postDataBuffer();
    if (body && body.length <= 16_384) {
      if (["application/x-www-form-urlencoded", "multipart/form-data"].includes(media)) {
        encoding = media.startsWith("multipart") ? "multipart" : "form";
        const data = await new Request(url, { method: "POST", headers: { "content-type": contentType }, body }).formData().catch(() => null);
        if (data) fields = [...data];
      } else if (media === "application/json") {
        encoding = "json";
        try {
          const json = JSON.parse(body);
          if (json && typeof json === "object" && !Array.isArray(json)) fields = Object.entries(json);
        } catch {
          // Preserve only the observed encoding and route.
        }
      }
    }
  }
  const company = (method === "GET" ? fields : [...url.searchParams, ...fields]).filter(([key]) => scopeKey.test(key));
  const explore = fields.filter(([key]) => /explor/i.test(key));
  const byName = new Map();
  for (const [key, value] of fields) {
    if (identifier.test(key) && fieldWord.test(key)) {
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(value);
    }
  }
  const fieldNames = [...byName.keys()].sort().slice(0, 32);
  const fixedDefaults = Object.fromEntries(fieldNames.filter((key) => {
    const values = byName.get(key);
    return !tokenKey.test(key) && !scopeKey.test(key) && !groupIdKey.test(key) && values.length <= 8 && values.every((value) => fixedValue.has(value));
  }).map((key) => [key, byName.get(key)]));
  return {
    method, route, encoding, fieldNames, fixedDefaults,
    fieldCounts: fieldNames.map((name) => ({ name, count: Math.min(byName.get(name).length, 99) })),
    companyPresent: company.length > 0,
    companyMatches: company.length > 0 && company.every(([, value]) => value === companyId || (Number.isSafeInteger(value) && String(value) === companyId)),
    explorePresent: explore.length > 0,
    exploreOn: explore.some(([, value]) => /^(?:true|on|1)$/i.test(String(value))),
  };
}

async function inspectDirectory(page, companyId) {
  const links = await page.locator('a[href*="group" i]').evaluateAll((nodes, { origin, companyId, groupIdKey }) => {
    const idKey = new RegExp(groupIdKey, "i");
    return nodes.flatMap((link) => {
      const url = new URL(link.href);
      const company = url.searchParams.getAll("company_id");
      if (url.origin !== origin || url.pathname !== "/Group" || company.length > 1 || (company.length && company[0] !== companyId)) return [];
      const ids = [...url.searchParams].filter(([key, value]) => idKey.test(key) && /^[1-9][0-9]{0,15}$/.test(value));
      const names = [...url.searchParams.keys()].filter((key) => key === "company_id" || idKey.test(key)).sort();
      const label = (link.getAttribute("aria-label") || link.textContent || "").trim();
      if (names.length !== url.searchParams.size || !link.getClientRects().length) return [];
      if (ids.length === 1) return [{ edit: true, path: url.pathname, parameterNames: names }];
      return /^(?:\+\s*)?new (?:user )?group$/i.test(label) ? [{ edit: false, path: url.pathname, parameterNames: names }] : [];
    }).slice(0, 32);
  }, { origin, companyId, groupIdKey: groupIdKey.source });
  const editRoutes = [...new Map(links.filter(({ edit }) => edit).map(({ path, parameterNames }) => [parameterNames.join(), { path, parameterNames }])).values()].slice(0, 4);
  const create = links.filter(({ edit }) => !edit);
  const layout = await page.locator('a[href*="group_id="]').evaluateAll((nodes, { origin, companyId }) => {
    const tables = new Set();
    const defaultNames = new Set(["administrators", "create/edit documents", "view documents"]);
    const matchedDefaultNames = new Set();
    for (const node of nodes) {
      const url = new URL(node.href);
      if (!node.getClientRects().length || url.origin !== origin || url.pathname !== "/Group" ||
        url.searchParams.get("company_id") !== companyId) continue;
      const table = node.closest("table");
      if (table) tables.add(table);
      const name = (node.textContent || "").toLowerCase().trim();
      if (defaultNames.has(name)) matchedDefaultNames.add(name);
    }
    return {
      groupTables: tables.size,
      nameHeaderPresent: [...tables].some((table) => [...table.querySelectorAll("th")].some((header) => header.textContent.trim().toLowerCase() === "name")),
      builtIns: matchedDefaultNames.size,
      filterPresent: [...tables].some((table) => [...(table.parentElement?.querySelectorAll('input[type="search"], .dt-paging, .dataTables_paginate, .pagination') ?? [])].some((control) => control.getClientRects().length)),
    };
  }, { origin, companyId });
  return { editRoutes, newGroupRoute: create.length === 1 ? { path: create[0].path, parameterNames: create[0].parameterNames } : null, layout };
}

async function inspectPilotReadback(page, context, companyId) {
  const candidate = await page.locator('a[href*="group_id="]').evaluateAll((links, { origin, companyId }) => {
    const builtIns = new Set(["administrators", "create/edit documents", "view documents"]);
    for (const link of links) {
      const url = new URL(link.href);
      const id = url.searchParams.get("group_id");
      const name = link.textContent?.trim();
      if (link.getClientRects().length && name && !builtIns.has(name.toLowerCase()) &&
        url.origin === origin && url.pathname === "/Group" && url.searchParams.size === 2 &&
        url.searchParams.get("company_id") === companyId && /^[1-9][0-9]{0,15}$/.test(id || "")) return { id, name };
    }
    return null;
  }, { origin, companyId });
  if (!candidate) return null;
  const get = async (path, search) => {
    const url = new URL(path, origin);
    url.search = new URLSearchParams(search).toString();
    const response = await context.request.get(url.href, {
      maxRedirects: 0, timeout, headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    });
    const json = response.ok() && /^application\/json\b/i.test(response.headers()["content-type"] ?? "")
      ? await response.json().catch(() => null) : null;
    return { status: response.status(), json };
  };
  const [details, membership] = await Promise.all([
    get("/Group/GetGroupDetails", { company_id: companyId, group_id: candidate.id }),
    get("/Group/AjaxGetGroupMembers", { group_id: candidate.id }),
  ]);
  return {
    detailsHttpStatus: details.status,
    membersHttpStatus: membership.status,
    nameMatches: details.json?.Name === candidate.name,
    notesPresent: typeof details.json?.Notes === "string" || details.json?.Notes === null,
    explorePresent: typeof details.json?.CanExplore === "boolean",
    membersArray: Array.isArray(membership.json?.members),
  };
}

async function inspectControls(page) {
  return page.evaluate(({ identifier, fieldWord, origin, groupPath }) => {
    const safe = (value) => new RegExp(identifier).test(value ?? "") && new RegExp(fieldWord, "i").test(value) ? value : "";
    const visible = (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible";
    const text = (node) => (node?.textContent ?? "").trim().replace(/\s+/g, " ").replace(/\s*[:*]$/, "");
    const headingPresent = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],legend,.modal-title,div,span')].some((node) =>
      /^new user group$/i.test(text(node)) && visible(node),
    );
    const saves = [...document.querySelectorAll('button,input[type="submit"],input[type="button"],a,[role="button"]')].filter((node) =>
      /^save$/i.test((node.getAttribute("aria-label") || node.textContent || node.value || "").trim()) && visible(node),
    );
    const save = saves.length === 1 ? saves[0] : null;
    function groupAction(value) {
      if (!value) return null;
      try {
        const url = new URL(value, document.baseURI);
        if (url.origin === origin && !url.username && !url.password && new RegExp(groupPath, "i").test(url.pathname)) {
          return { path: url.pathname, parameterNames: [...new Set([...url.searchParams.keys()].filter(safe))].sort().slice(0, 12) };
        }
      } catch {
        // Leave malformed actions unset.
      }
      return null;
    }
    const candidateForms = [...document.forms].filter((node) => visible(node) && (headingPresent || groupAction(node.getAttribute("action"))));
    const form = save?.form ?? save?.closest("form") ?? (candidateForms.length === 1 ? candidateForms[0] : null);
    const container = form || save?.closest('dialog,[role="dialog"],main') || document;
    const controlTypes = new Set(["text", "hidden", "checkbox", "radio", "textarea", "select-one", "select-multiple", "button", "submit", "number", "email"]);
    const controls = [...document.querySelectorAll("input,textarea,select")];
    const fields = [];
    const draft = {};
    for (const [index, control] of controls.entries()) {
      if (form ? control.form !== form : !container.contains(control)) continue;
      const id = safe(control.id), name = safe(control.name);
      if (!id && !name) continue;
      const type = controlTypes.has(control.type) ? control.type : "other";
      const labels = [control.getAttribute("aria-label"), ...Array.from(control.labels ?? [], text),
        text(control.closest("tr")?.querySelector("th,td")), text(control.parentElement?.previousElementSibling), text(control.parentElement)];
      let label = "other";
      if (control.id === "group_title" || labels.some((value) => /^group$/i.test(value ?? ""))) label = "group";
      if (control.id === "group_notes" || labels.some((value) => /^notes$/i.test(value ?? ""))) label = "notes";
      if (control.id === "chkCanExplore" || labels.some((value) => /^users in this group can explore$/i.test(value ?? ""))) label = "explore";
      fields.push({ name, id, type, label, ...(["checkbox", "radio"].includes(type) ? { checked: control.checked } : {}) });
      if ((visible(control) || control.id === "chkCanExplore") && ["group", "notes", "explore"].includes(label)) {
        if (Object.hasOwn(draft, label)) draft[label] = null;
        else if ((label === "group" && type === "text" && !control.value.trim()) ||
          (label === "notes" && ["textarea", "text"].includes(type) && !control.value.trim()) ||
          (label === "explore" && type === "checkbox")) draft[label] = index;
        else draft[label] = null;
      }
    }
    const action = groupAction(save?.getAttribute("formaction") || form?.getAttribute("action"));
    const method = (save?.getAttribute("formmethod") || form?.method || "none").toLowerCase();
    return {
      headingPresent, savePresent: !!save, fields: fields.slice(0, 32), action,
      method: ["get", "post", "dialog", "none"].includes(method) ? method : "other",
      draft: headingPresent && save && [draft.group, draft.notes, draft.explore].every(Number.isInteger) ? draft : null,
      saveIndex: save ? [...document.querySelectorAll('button,input[type="submit"],input[type="button"],a,[role="button"]')].indexOf(save) : null,
    };
  }, { identifier: identifier.source, fieldWord: fieldWord.source, origin, groupPath: groupPath.source });
}

function emptyReport() {
  return {
    stage: "browser",
    directory: { httpStatus: null, scopeVerified: false, editRoutes: [], newGroupRoute: null },
    form: { httpStatus: null, scopeVerified: false, headingPresent: false, savePresent: false, method: "none", action: null, fields: [] },
    submit: null,
  };
}

async function inspectGroupPage({ page, context, companyId, fromAuthenticatedDirectory }) {
  const directoryUrl = companyDirectoryUrl(companyId);
  const formUrl = `${origin}/Group?company_id=${companyId}`;
  const report = emptyReport();
  const { directory, form } = report;
  let waitTimer;
  try {
    if (page.context() !== context || context.pages().length !== 1 || context.serviceWorkers().length) return report;
    const observed = Promise.withResolvers();
    let outboundNavigation = fromAuthenticatedDirectory ? null : directoryUrl;
    let sealed = false;
    let capture = false;
    let assetCount = 0;
    let blockedScripts = 0;
    let blockedReads = 0;
    await context.route("**/*", async (route) => {
      const request = route.request();
      try {
        const url = new URL(request.url());
        if (sealed) {
          if (capture && !report.submit && request.method() === "POST" && url.origin === origin &&
            url.pathname === "/Group/AjaxNewGroup" && request.frame() === page.mainFrame()) {
            const submission = await submissionShape(request, companyId);
            if (submission && !report.submit) {
              report.submit = submission;
              await route.abort().catch(() => {});
              observed.resolve();
              return;
            }
          }
        } else if (request.method() === "GET" && request.isNavigationRequest() && request.frame() === page.mainFrame() && url.href === outboundNavigation) {
          outboundNavigation = null;
          assetCount = 0;
          if (fromAuthenticatedDirectory && url.href === formUrl) return await route.continue();
          const response = await route.fetch({ maxRedirects: 0, timeout });
          (url.href === directoryUrl ? directory : form).httpStatus = response.status();
          if (response.ok()) return await route.fulfill({ response });
        } else if (assetCount < navigationAssetLimit) {
          const media = staticResponseType(request, url);
          if (media) {
            assetCount++;
            if (fromAuthenticatedDirectory && url.origin === origin) return await route.continue();
            const headers = { ...request.headers(), referer: origin };
            if (url.origin !== origin) Object.assign(headers, { cookie: "", authorization: "" });
            const response = await route.fetch({ headers, maxRedirects: 0, timeout });
            if (response.ok() && media.test(response.headers()["content-type"] ?? "") && Number(response.headers()["content-length"] ?? 0) <= 16_000_000) {
              return await route.fulfill({ response });
            }
          }
        }
      } catch {
        // Report only sanitized, finite outcomes, with no browser errors.
      }
      if (!sealed && request.method() === "GET" && report.stage === "form_get") {
        blockedReads = Math.min(blockedReads + 1, 1000);
        if (request.resourceType() === "script") blockedScripts = Math.min(blockedScripts + 1, 1000);
      }
      await route.abort().catch(() => {});
    });
    await context.routeWebSocket("**/*", (socket) => socket.close());
    report.stage = "directory";
    if (fromAuthenticatedDirectory) {
      directory.scopeVerified = isCompanyDirectory(new URL(page.url()), companyId);
      if (!directory.scopeVerified) return report;
      const status = await page.evaluate(() => performance.getEntriesByType("navigation")[0]?.responseStatus).catch(() => null);
      if (Number.isInteger(status) && status >= 100 && status <= 599) directory.httpStatus = status;
    } else {
      const directoryResponse = await page.goto(directoryUrl, { waitUntil: "domcontentloaded", timeout }).catch(() => null);
      directory.scopeVerified = directoryResponse?.ok() === true && isCompanyDirectory(new URL(page.url()), companyId);
    }
    if (directory.scopeVerified) {
      Object.assign(directory, await inspectDirectory(page, companyId).catch(() => ({})));
      if (fromAuthenticatedDirectory) {
        directory.readback = await inspectPilotReadback(page, context, companyId).catch(() => null);
      }
    }
    report.stage = "form_get";
    outboundNavigation = formUrl;
    let response;
    if (fromAuthenticatedDirectory) {
      const create = page.getByRole("link", { name: /^(?:\+\s*)?new (?:user )?group$/i }).filter({ visible: true });
      if (await create.count() !== 1 || !await create.evaluate((link, expected) => link.href === expected && !link.download, formUrl)) return report;
      await create.evaluate((link) => { if (link.target) link.target = "_self"; });
      const observedResponse = page.waitForResponse((candidate) =>
        candidate.url() === formUrl && candidate.request().isNavigationRequest(), { timeout },
      ).catch(() => null);
      await create.click({ noWaitAfter: true, timeout });
      response = await observedResponse;
      await page.waitForURL(formUrl, { waitUntil: "domcontentloaded", timeout }).catch(() => {});
    } else {
      response = await page.goto(formUrl, { referer: directoryUrl, waitUntil: "domcontentloaded", timeout });
    }
    if (response) form.httpStatus = response.status();
    form.scopeVerified = response?.ok() === true && !response.request().redirectedFrom() && page.url() === formUrl;
    if (!form.scopeVerified) return report;
    await page.getByText(/^new user group$/i).first().waitFor({ state: "visible", timeout }).catch(() => {});
    report.stage = "form";
    const { draft, saveIndex, ...controls } = await inspectControls(page);
    Object.assign(form, controls);
    const structure = await page.evaluate(() => {
      const maxCount = (count) => Math.min(count, 1000);
      const inputs = [...document.querySelectorAll("input,textarea,select,button")];
      const body = (document.body?.innerText || "").slice(0, 12000);
      const group = /\b(?:new|edit)\s+(?:user\s+)?group\b/i;
      return {
        forms: maxCount(document.forms.length),
        controls: maxCount(inputs.length),
        visibleControls: maxCount(inputs.filter((node) => node.getClientRects().length && getComputedStyle(node).visibility === "visible").length),
        iframes: maxCount(document.querySelectorAll("iframe").length),
        titleHasGroup: group.test(document.title),
        bodyHasGroup: group.test(body),
        accessDenied: /access denied|forbidden|not authori[sz]ed|permission denied/i.test(body),
        bodyHasLogin: Boolean(document.querySelector('input[type="password"]')) && /(?:sign|log) in/i.test(body),
      };
    });
    form.structure = { ...structure, blockedScripts, blockedReads };
    form.draftFound = Boolean(draft);
    if (draft && context.pages().length === 1 && context.serviceWorkers().length === 0) {
      // Seal every request before any example is put in the document.
      sealed = true;
      const fields = page.locator("input,textarea,select");
      await fields.nth(draft.group).fill(draftName, { timeout });
      await fields.nth(draft.notes).fill(draftNotes, { timeout });
      const explore = fields.nth(draft.explore);
      await explore.evaluate((checkbox) => { if (!checkbox.checked) checkbox.click(); });
      form.exploreChecked = await explore.isChecked();
      const knownSave = page.locator('#group-form button[data-testid="group-save-button"]');
      const save = await knownSave.count() === 1
        ? knownSave
        : page.locator('button,input[type="submit"],input[type="button"],a,[role="button"]').nth(saveIndex);
      form.saveEnabled = await save.isEnabled();
      if (!form.exploreChecked) return report;
      capture = true;
      const waited = new Promise((resolve) => { waitTimer = setTimeout(resolve, timeout); });
      await Promise.all([save.evaluate((button) => button.click()).catch(() => {}), Promise.race([observed.promise, waited])]);
      if (report.submit) report.stage = "submit";
    }
  } catch {
    // Return partial evidence without credentials, form values, markup, or errors.
  } finally {
    clearTimeout(waitTimer);
  }
  return report;
}

// The caller owns this diagnostic context and closes it after the probe. Keep
// the read-only routes in place until it closes.
export async function inspectAuthenticatedWorkspaceGroupForm({ page, context, companyId }) {
  return inspectGroupPage({ page, context, companyId, fromAuthenticatedDirectory: true });
}

export async function inspectWorkspaceGroupForm({ chromium, authenticateAdmin, companyId, executablePath }) {
  let browser;
  try {
    const cookies = await authenticateAdmin();
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.addCookies(cookies.map((cookie) => ({ ...cookie, expires: cookie.expires ? cookie.expires / 1000 : -1 })));
    const page = await context.newPage();
    return await inspectGroupPage({ page, context, companyId, fromAuthenticatedDirectory: false });
  } catch {
    return emptyReport();
  } finally {
    await browser?.close().catch(() => {});
  }
}
