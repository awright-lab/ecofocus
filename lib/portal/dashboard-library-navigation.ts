export const DASHBOARD_SEARCH_MAX_LENGTH = 120;

type DashboardLibraryState = { query: string; tag: string; page: number };
type AdminDashboardLibrary = { viewerCompanyId: string; filterCompanyId: string | null };
type DetailSearchParams = Record<string, string | string[] | undefined>;

export function readDashboardLibraryState(params: Pick<URLSearchParams, "get">): DashboardLibraryState {
  const page = Number(params.get("page"));

  return {
    query: (params.get("q") || "").slice(0, DASHBOARD_SEARCH_MAX_LENGTH),
    tag: (params.get("tag") || "All").slice(0, DASHBOARD_SEARCH_MAX_LENGTH),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

export function writeDashboardLibraryState(params: URLSearchParams, state: DashboardLibraryState) {
  for (const [key, value] of [
    ["q", state.query],
    ["tag", state.tag === "All" ? "" : state.tag],
    ["page", state.page > 1 ? String(state.page) : ""],
  ]) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
}

function pathWithParams(path: string, params: URLSearchParams) {
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

export function getDashboardLibraryReportHref(slug: string, state: DashboardLibraryState, adminLibrary?: AdminDashboardLibrary) {
  const params = new URLSearchParams();
  if (adminLibrary) {
    params.set("from", "library");
    params.set("company", adminLibrary.viewerCompanyId);
    if (adminLibrary.filterCompanyId) params.set("libraryCompany", adminLibrary.filterCompanyId);
  }
  writeDashboardLibraryState(params, state);
  return pathWithParams(`/portal/dashboards/${encodeURIComponent(slug)}`, params);
}

export function getDashboardLibraryReturn(query: DetailSearchParams, isSupportAdmin: boolean, selectedCompanyId: string) {
  const get = (key: string) => {
    const value = query[key];
    return (Array.isArray(value) ? value[0] : value) ?? null;
  };
  const fromLibrary = isSupportAdmin && get("from") === "library";
  const params = new URLSearchParams();

  if (fromLibrary && get("libraryCompany") === selectedCompanyId) params.set("company", selectedCompanyId);
  writeDashboardLibraryState(params, readDashboardLibraryState({ get }));

  return {
    href: pathWithParams(fromLibrary ? "/portal/admin/library" : "/portal/dashboards", params),
    fromLibrary,
  };
}
