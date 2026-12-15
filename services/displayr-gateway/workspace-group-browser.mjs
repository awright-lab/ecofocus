import { companyDirectoryUrl, isCompanyDirectory } from "./account-directory.mjs";

const origin = "https://app.displayr.com";
const pathPattern = /^\/(?:MyAccount|Account|Company|Settings|CompanySettings|Group|Groups|UserGroup|UserGroups|(?:Edit|New|Add)(?:User)?Group|AjaxNewGroup|AjaxEditGroup|AjaxSaveGroup|New|Add|Edit|Save)(?:\/(?:Account|Company|Settings|Group|Groups|UserGroup|UserGroups|(?:Edit|New|Add)(?:User)?Group|AjaxNewGroup|AjaxEditGroup|AjaxSaveGroup|New|Add|Edit|Save))*\/?$/i;
const groupLinkPath = /^\/(?:[a-z]+\/){0,3}[a-z]+\/?$/i;
const groupLinkSegment = /^(?:myaccount|account|company|settings|companysettings|user|users|admin|administration|new|add|edit|view|list|manage|directory|permissions|access|save|(?:ajax|get|list|load|add|new|edit|create|manage|view|save)?(?:user|company|account)?groups?(?:directory|settings|membership|management|members|permissions|list|details|edit|new|add)?)$/i;
const newGroupPath = /^\/(?:(?:New|Add)(?:User)?Group|(?:User)?Group|(?:User)?Groups?\/(?:New|Add))\/?$/i;
const namePattern = /^(?!.*[0-9]{3})(?=[A-Za-z_][A-Za-z0-9_.\[\]-]{0,63}$)(?:id|tab|return(?:Url)?|redir|action|mode|submit|save|cancel|.*(?:company|group|name|description|note|explor|member|role|permission|user|access|csrf|xsrf|forgery|verificationtoken|visibility|filter|search).*)$/i;
const groupIdPattern = /^(?:id|group_?id|user_?group_?id)$/i;
const numberId = /^[1-9][0-9]{0,15}$/;
const elevatedGroupIds = ["2886362", "2886363", "2886364"];
const timeout = 5000;
const assetOrigins = new Set([
  origin,
  "https://static-assets.prod.displayr.com",
  "https://displayr-app-image.displayr.com",
  "https://widget-cdn.displayr.com",
]);
const assetTypes = {
  script: [/\.(?:js|mjs)$/i, /^(?:(?:application|text)\/(?:x-)?javascript)\b/i],
  stylesheet: [/\.css$/i, /^text\/css\b/i],
  font: [/\.(?:woff2?|ttf|otf)$/i, /^(?:font\/|application\/(?:x-)?(?:font-|octet-stream))/i],
  image: [/\.(?:svg|png|jpe?g|gif|webp|avif|ico)$/i, /^image\//i],
};

function assetType(url, request) {
  const type = request.resourceType();
  const extension = assetTypes[type]?.[0];
  const bundle = (type === "script" || type === "stylesheet") &&
    /^\/(?:bundles(?:\/[a-z0-9_-]+)+|content\/css)$/i.test(url.pathname);
  if (!extension || !assetOrigins.has(url.origin) || url.username || url.password ||
    !/^\/[a-z0-9_./@-]{1,320}$/i.test(url.pathname) || (!extension.test(url.pathname) && !bundle) ||
    (url.origin === origin && !/^\/(?:scripts?|css|js|content|assets?|static|bundles|dist|build|images?|img|fonts?|lib|resources|vendor)(?:\/|$)/i.test(url.pathname)) ||
    ![...url.searchParams].every(([key, value]) => /^(?:v|ver|version|hash|rev|cache|cachebust|t|ts|cb|_)$/i.test(key) && /^[a-z0-9_.-]{1,128}$/i.test(value))) return null;
  return type;
}

function groupReadWithoutCompany(url) {
  return url.origin === origin && !url.username && !url.password &&
    /^\/(?:Groups?|UserGroups?|(?:Edit|New|Add)(?:User)?Group)(?:\/(?:New|Add|Edit))?\/?$/i.test(url.pathname) &&
    url.searchParams.size <= 1 &&
    [...url.searchParams].every(([key, value]) => groupIdPattern.test(key) && numberId.test(value));
}

function canRead(url, companyId) {
  const companies = url.searchParams.getAll("company_id");
  return url.origin === origin && !url.username && !url.password &&
    pathPattern.test(url.pathname) && !/(?:ajax|\/save\/?$)/i.test(url.pathname) &&
    companies.length === 1 && companies[0] === companyId &&
    [...url.searchParams].every(([key, value]) => {
      if (url.searchParams.getAll(key).length !== 1) return false;
      if (key === "company_id") return true;
      if (key === "tab") return /^(?:settings|company|groups?)$/i.test(value);
      return groupIdPattern.test(key) && numberId.test(value);
    });
}

function routeShape(url) {
  return url && url.origin === origin && !url.username && !url.password && pathPattern.test(url.pathname) ? {
    path: url.pathname,
    parameterNames: [...new Set([...url.searchParams.keys()].filter((key) => namePattern.test(key)))].sort().slice(0, 12),
  } : null;
}

function structure(page, companyId) {
  return page.evaluate(({ origin, companyId, paths, hintPath, hintSegment, newPath, names, idNames, numbers, elevatedGroupIds }) => {
    const pathPattern = new RegExp(paths, "i");
    const hintPathPattern = new RegExp(hintPath, "i");
    const hintSegmentPattern = new RegExp(hintSegment, "i");
    const newPathPattern = new RegExp(newPath, "i");
    const namePattern = new RegExp(names, "i");
    const groupIdPattern = new RegExp(idNames, "i");
    const numberId = new RegExp(numbers);
    const safeName = (value) => namePattern.test(value ?? "") ? value : "";
    const visible = (node) => node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility === "visible";
    function locationFor(href) {
      try {
        const url = new URL(href, document.baseURI);
        if (url.origin === origin && !url.username && !url.password) return url;
      } catch {
        return null;
      }
      return null;
    }
    function shape(url) {
      return url && pathPattern.test(url.pathname) ? {
        path: url.pathname,
        parameterNames: [...new Set([...url.searchParams.keys()].filter(safeName))].sort().slice(0, 12),
      } : null;
    }
    const links = [...document.querySelectorAll("a[href]")];
    const editRoutes = [];
    const groupRelatedLinks = [];
    const newGroupLinkIndexes = [];
    let editLinkIndex = -1;
    let protectedNewUserPresent = false;
    for (const [index, link] of links.entries()) {
      const url = locationFor(link.href);
      const companyValues = url?.searchParams.getAll("company_id") ?? [];
      if (!url || companyValues.length > 1 || (companyValues.length === 1 && companyValues[0] !== companyId)) continue;
      const linkVisible = visible(link);
      const groupsTab = /^(?:user)?groups?$/i.test(url.searchParams.get("tab") ?? "") || /^#(?:user)?groups?$/i.test(url.hash);
      if ((/group/i.test(url.pathname) || groupsTab) && hintPathPattern.test(url.pathname) &&
        url.pathname.split("/").filter(Boolean).every((part) => hintSegmentPattern.test(part))) {
        const parameterNames = [...new Set([...url.searchParams.keys()].filter(safeName))].sort().slice(0, 12);
        const hint = groupRelatedLinks.find((entry) => entry.path === url.pathname && entry.parameterNames.join() === parameterNames.join());
        if (hint) hint.visible ||= linkVisible;
        else if (groupRelatedLinks.length < 12) groupRelatedLinks.push({ path: url.pathname, parameterNames, visible: linkVisible });
      }
      if (!linkVisible) continue;
      if (url.pathname === "/User" && companyValues.length === 1 && url.searchParams.size === 1 && !url.hash) protectedNewUserPresent = true;
      const linkName = (link.getAttribute("aria-label") || link.textContent || "").trim();
      if (newGroupLinkIndexes.length < 100 && newPathPattern.test(url.pathname) && url.searchParams.size === companyValues.length &&
        !/^(?:manage )?(?:user )?groups$/i.test(linkName)) newGroupLinkIndexes.push(index);
      const ids = [...url.searchParams.entries()].filter(([key]) => groupIdPattern.test(key));
      if (ids.length !== 1 || !numberId.test(ids[0][1]) || !/group/i.test(url.pathname)) continue;
      const route = shape(url);
      if (!route) continue;
      if (editRoutes.length < 4 && !editRoutes.some((entry) => JSON.stringify(entry) === JSON.stringify(route))) {
        editRoutes.push(route);
      }
      if (editLinkIndex < 0 && !elevatedGroupIds.includes(ids[0][1])) editLinkIndex = index;
    }
    const saveButtons = [...document.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"], a')].filter((node) =>
      visible(node) && /^save(?: group)?$/i.test((node.getAttribute("aria-label") || node.innerText || node.value || "").trim()),
    );
    const save = saveButtons.length === 1 ? saveButtons[0] : null;
    const container = save?.form ?? save?.closest('form, dialog, [role="dialog"]');
    const form = container?.tagName === "FORM" ? container : null;
    const types = ["text", "hidden", "checkbox", "radio", "textarea", "select-one", "select-multiple", "search", "button", "submit", "number", "email"];
    function labelFor(field) {
      const label = [field.getAttribute("aria-label"), ...Array.from(field.labels ?? [], (item) => item.textContent)].join(" ");
      if (/\bexplore\b/i.test(label)) return "explore";
      if (/\bmembers?(?:hip)?\b/i.test(label)) return "members";
      if (/\bnotes?\b|\bdescription\b/i.test(label)) return "notes";
      if (/\bname\b/i.test(label)) return "name";
      if (/\brole\b|\buser type\b/i.test(label)) return "role";
      if (/\bpermissions?\b|\baccess\b/i.test(label)) return "permission";
      return "other";
    }
    const fields = Array.from(form?.elements ?? (container || document).querySelectorAll("input,select,textarea"))
      .map((field) => {
        const name = safeName(field.name), id = safeName(field.id);
        const type = field.tagName === "TEXTAREA" ? "textarea" : field.type;
        return name || id ? {
          name,
          id,
          type: types.includes(type) ? type : "other",
          label: labelFor(field),
          ...(["radio", "checkbox"].includes(type) ? { checked: field.checked } : {}),
        } : null;
      }).filter(Boolean).slice(0, 40);
    const action = save?.getAttribute("formaction") || form?.getAttribute("action");
    const method = save?.getAttribute("formmethod") || form?.method || "none";
    return {
      editRoutes,
      editLinkIndex,
      groupRelatedLinks,
      newGroupLinkIndexes,
      protectedNewUserPresent,
      groupHeadingPresent: [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],legend')].some((heading) =>
        visible(heading) && /^(?:manage )?(?:user )?groups?(?: management)?$/i.test((heading.textContent ?? "").trim()),
      ),
      location: shape(locationFor(location.href)),
      form: save ? {
        action: action ? shape(locationFor(action)) : null,
        method: ["get", "post", "dialog", "none"].includes(method.toLowerCase()) ? method.toLowerCase() : "other",
        fields,
        savePresent: true,
      } : null,
    };
  }, {
    origin, companyId, paths: pathPattern.source, names: namePattern.source,
    hintPath: groupLinkPath.source, hintSegment: groupLinkSegment.source, newPath: newGroupPath.source,
    idNames: groupIdPattern.source, numbers: numberId.source, elevatedGroupIds,
  });
}

function controls(page, name) {
  let role = page.getByRole("button", { name }).or(page.getByRole("link", { name })).or(page.getByRole("tab", { name }));
  role = role.filter({ visible: true });
  const text = page.getByText(name).filter({ visible: true });
  return {
    available: role.or(text),
    find: async () => await role.count() ? role : text,
  };
}

async function controlLink(control) {
  const href = await control.evaluate((node) => node.closest("a[href]")?.href ?? null);
  try {
    return href ? new URL(href) : null;
  } catch {
    return null;
  }
}

export function createWorkspaceGroupBrowser({ chromium, authenticateAdmin, companyId, executablePath }) {
  const directoryUrl = companyDirectoryUrl(companyId);
  return async function inspectWorkspaceGroupForm() {
    const report = {
      stage: "browser", directoryHttpStatus: null, directoryScopeVerified: false,
      groupsControlCount: 0, newGroupControlCount: 0,
      groupRelatedLinks: [], groupHeadingPresent: false, protectedNewUserPresent: false,
      editRoutes: [], newGroupRoute: null, form: null, editForm: null,
    };
    let browser;
    try {
      const cookies = await authenticateAdmin();
      browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
      const context = await browser.newContext({ serviceWorkers: "block" });
      await context.addCookies(cookies.map((cookie) => ({ ...cookie, expires: cookie.expires ? cookie.expires / 1000 : -1 })));
      await context.routeWebSocket("**/*", (socket) => socket.close());
      const page = await context.newPage();
      const newGroupControl = controls(page, /^(?:\+\s*)?(?:new|add) (?:a )?(?:user )?group$/i);
      const groupsControl = controls(page, /^(?:manage )?(?:user )?groups$/i);
      const saveControl = controls(page, /^save(?: group)?$/i);
      let permittedUnscopedUrl = null;
      let assetCount = 0;
      const withoutFragment = (url) => `${url.origin}${url.pathname}${url.search}`;
      const verified = (url) => canRead(url, companyId) ||
        (groupReadWithoutCompany(url) && withoutFragment(url) === permittedUnscopedUrl);
      await context.route("**/*", async (route) => {
        const request = route.request();
        try {
          const url = new URL(request.url());
          if (["GET", "HEAD"].includes(request.method()) && request.isNavigationRequest() &&
            request.frame() === page.mainFrame() && verified(url)) {
            // Resolve only this request. Following a redirect could bypass Playwright routing.
            const response = await route.fetch({ maxRedirects: 0, timeout });
            if (url.href === directoryUrl && report.directoryHttpStatus === null) report.directoryHttpStatus = response.status();
            if (response.ok()) return await route.fulfill({ response });
          }
          const type = request.method() === "GET" && assetCount < 80 && assetType(url, request);
          if (type) {
            assetCount++;
            const headers = { ...request.headers(), referer: origin };
            if (url.origin !== origin) Object.assign(headers, { cookie: "", authorization: "" });
            const response = await route.fetch({ headers, maxRedirects: 0, timeout });
            if (response.ok() && assetTypes[type][1].test(response.headers()["content-type"] ?? "") &&
              Number(response.headers()["content-length"] ?? 0) <= 16_000_000) {
              return await route.fulfill({ response });
            }
          }
        } catch {
          // Only the finite probe stage is recorded.
        }
        return route.abort().catch(() => {});
      });
      async function clickScoped(control, link) {
        if (link && groupReadWithoutCompany(link) && verified(new URL(page.url()))) {
          permittedUnscopedUrl = withoutFragment(link);
        }
        await control.click({ timeout });
        await page.waitForLoadState("domcontentloaded", { timeout });
        return verified(new URL(page.url()));
      }
      function appendDirectoryHints(snapshot) {
        report.editRoutes = snapshot.editRoutes;
        report.groupHeadingPresent ||= snapshot.groupHeadingPresent;
        report.protectedNewUserPresent ||= snapshot.protectedNewUserPresent;
        for (const hint of snapshot.groupRelatedLinks) {
          const existing = report.groupRelatedLinks.find((entry) => entry.path === hint.path && entry.parameterNames.join() === hint.parameterNames.join());
          if (existing) existing.visible ||= hint.visible;
          else if (report.groupRelatedLinks.length < 12) report.groupRelatedLinks.push(hint);
        }
      }
      async function openGroupSettings(record) {
        permittedUnscopedUrl = null;
        const response = await page.goto(directoryUrl, { waitUntil: "domcontentloaded", timeout });
        if (!response?.ok() || !isCompanyDirectory(new URL(page.url()), companyId)) return null;
        if (record) report.directoryScopeVerified = true;
        await newGroupControl.available.or(groupsControl.available).first().waitFor({ state: "visible", timeout }).catch(() => {});
        let snapshot = await structure(page, companyId);
        let newGroup = await newGroupControl.find();
        const groups = await groupsControl.find();
        const groupsCount = await groups.count();
        if (record) {
          report.groupsControlCount = Math.min(groupsCount, 99);
          appendDirectoryHints(snapshot);
        }
        if (await newGroup.count() === 0 && snapshot.newGroupLinkIndexes.length === 0 && groupsCount === 1) {
          if (!await clickScoped(groups, await controlLink(groups))) return null;
          await newGroupControl.available.first().waitFor({ state: "visible", timeout }).catch(() => {});
          newGroup = await newGroupControl.find();
          snapshot = await structure(page, companyId);
          if (record) appendDirectoryHints(snapshot);
        }
        const namedCount = await newGroup.count();
        const newGroupCount = namedCount || snapshot.newGroupLinkIndexes.length;
        if (namedCount === 0 && newGroupCount === 1) newGroup = page.locator("a[href]").nth(snapshot.newGroupLinkIndexes[0]);
        if (record) report.newGroupControlCount = Math.min(newGroupCount, 99);
        if (!verified(new URL(page.url())) || newGroupCount !== 1) return null;
        return newGroup;
      }
      report.stage = "directory";
      const newGroup = await openGroupSettings(true);
      if (!newGroup) return report;
      report.stage = "groups";
      const groups = await structure(page, companyId);
      report.editRoutes = groups.editRoutes;
      const link = await controlLink(newGroup);
      report.newGroupRoute = routeShape(link);
      if (!await clickScoped(newGroup, link)) return report;
      report.stage = "new_group";
      await saveControl.available.first().waitFor({ state: "visible", timeout }).catch(() => {});
      const opened = await structure(page, companyId);
      if (!report.newGroupRoute) report.newGroupRoute = opened.location;
      report.form = opened.form;
      if (opened.form) report.stage = "form";
      if (groups.editLinkIndex >= 0 && await openGroupSettings(false)) {
        const { editLinkIndex } = await structure(page, companyId);
        if (editLinkIndex >= 0) {
          const edit = page.locator("a[href]").nth(editLinkIndex);
          if (await clickScoped(edit, await controlLink(edit))) {
            await saveControl.available.first().waitFor({ state: "visible", timeout }).catch(() => {});
            report.editForm = (await structure(page, companyId)).form;
          }
        }
      }
    } catch {
      // Return partial structural evidence without arbitrary browser error text.
    } finally {
      await browser?.close().catch(() => {});
    }
    return report;
  };
}
