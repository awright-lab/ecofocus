import { companyDirectoryUrl, isCompanyDirectory } from "./account-directory.mjs";

const origin = "https://app.displayr.com";
const pathPattern = /^\/(?:MyAccount|Account|Company|Settings|CompanySettings|Group|Groups|UserGroup|UserGroups|EditGroup|NewGroup|AjaxNewGroup|AjaxEditGroup|AjaxSaveGroup|New|Edit|Save)(?:\/(?:Account|Company|Settings|Group|Groups|UserGroup|UserGroups|EditGroup|NewGroup|AjaxNewGroup|AjaxEditGroup|AjaxSaveGroup|New|Edit|Save))*\/?$/i;
const namePattern = /^(?!.*[0-9]{3})(?=[A-Za-z_][A-Za-z0-9_.\[\]-]{0,63}$)(?:id|tab|return(?:Url)?|redir|action|mode|submit|save|cancel|.*(?:company|group|name|description|note|explor|member|role|permission|user|access|csrf|xsrf|forgery|verificationtoken|visibility|filter|search).*)$/i;
const groupIdPattern = /^(?:id|group_?id|user_?group_?id)$/i;
const numberId = /^[1-9][0-9]{0,15}$/;
const elevatedGroupIds = ["2886362", "2886363", "2886364"];
const timeout = 5000;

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

function structure(page, companyId) {
  return page.evaluate(({ origin, companyId, paths, names, idNames, numbers, elevatedGroupIds }) => {
    const pathPattern = new RegExp(paths, "i");
    const namePattern = new RegExp(names, "i");
    const groupIdPattern = new RegExp(idNames, "i");
    const numberId = new RegExp(numbers);
    const safeName = (value) => namePattern.test(value ?? "") ? value : "";
    const visible = (node) => node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility === "visible";
    function locationFor(href) {
      try {
        const url = new URL(href, document.baseURI);
        if (url.origin === origin && !url.username && !url.password && pathPattern.test(url.pathname)) return url;
      } catch {
        return null;
      }
      return null;
    }
    function shape(url) {
      return url && {
        path: url.pathname,
        parameterNames: [...new Set([...url.searchParams.keys()].filter(safeName))].sort().slice(0, 12),
      };
    }
    const links = [...document.querySelectorAll("a[href]")];
    const editRoutes = [];
    let editLinkIndex = -1;
    for (const [index, link] of links.entries()) {
      if (!visible(link)) continue;
      const url = locationFor(link.href);
      if (!url || url.searchParams.getAll("company_id").length !== 1 || url.searchParams.get("company_id") !== companyId) continue;
      const ids = [...url.searchParams.entries()].filter(([key]) => groupIdPattern.test(key));
      if (ids.length !== 1 || !numberId.test(ids[0][1]) || !/group/i.test(url.pathname)) continue;
      const route = shape(url);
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
    idNames: groupIdPattern.source, numbers: numberId.source, elevatedGroupIds,
  });
}

function button(page, name) {
  return page.getByRole("button", { name }).or(page.getByRole("link", { name }));
}

export function createWorkspaceGroupBrowser({ chromium, authenticateAdmin, companyId, executablePath }) {
  const directoryUrl = companyDirectoryUrl(companyId);
  return async function inspectWorkspaceGroupForm() {
    const report = { stage: "browser", editRoutes: [], newGroupRoute: null, form: null, editForm: null };
    let browser;
    try {
      const cookies = await authenticateAdmin();
      browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
      const context = await browser.newContext({ serviceWorkers: "block" });
      await context.addCookies(cookies.map((cookie) => ({ ...cookie, expires: cookie.expires ? cookie.expires / 1000 : -1 })));
      await context.routeWebSocket("**/*", (socket) => socket.close());
      const page = await context.newPage();
      await context.route("**/*", async (route) => {
        const request = route.request();
        try {
          if (request.isNavigationRequest() && request.frame() === page.mainFrame() &&
            ["GET", "HEAD"].includes(request.method()) && canRead(new URL(request.url()), companyId)) {
            // Resolve only this request. Following a redirect could bypass Playwright routing.
            const response = await route.fetch({ maxRedirects: 0, timeout });
            if (response.ok()) return await route.fulfill({ response });
          }
        } catch {
          // Only the finite probe stage is recorded.
        }
        return route.abort().catch(() => {});
      });
      async function openGroupSettings() {
        const response = await page.goto(directoryUrl, { waitUntil: "domcontentloaded", timeout });
        if (!response?.ok() || !isCompanyDirectory(new URL(page.url()), companyId)) return null;
        const newGroup = button(page, /^(?:\+\s*)?new group$/i);
        if (await newGroup.count() === 0) {
          const groups = button(page, /^groups$/i).or(page.getByRole("tab", { name: /^groups$/i }));
          if (await groups.count() !== 1) return null;
          await groups.click({ timeout });
          await page.waitForLoadState("domcontentloaded", { timeout });
        }
        if (!canRead(new URL(page.url()), companyId) || await newGroup.count() !== 1) return null;
        return newGroup;
      }
      report.stage = "directory";
      const newGroup = await openGroupSettings();
      if (!newGroup) return report;
      report.stage = "groups";
      const groups = await structure(page, companyId);
      report.editRoutes = groups.editRoutes;
      await newGroup.click({ timeout });
      await page.waitForLoadState("domcontentloaded", { timeout });
      if (!canRead(new URL(page.url()), companyId)) return report;
      report.stage = "new_group";
      const opened = await structure(page, companyId);
      report.newGroupRoute = opened.location;
      report.form = opened.form;
      if (opened.form) report.stage = "form";
      if (groups.editLinkIndex >= 0 && await openGroupSettings()) {
        const { editLinkIndex } = await structure(page, companyId);
        if (editLinkIndex >= 0) {
          await page.locator("a[href]").nth(editLinkIndex).click({ timeout });
          await page.waitForLoadState("domcontentloaded", { timeout });
          if (canRead(new URL(page.url()), companyId)) {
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
