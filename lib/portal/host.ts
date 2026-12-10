const DEFAULT_PORTAL_HOSTNAME = "portal.ecofocusresearch.com";

function normalizeHost(host?: string | null) {
  return (host || "").toLowerCase().replace(/:\d+$/, "");
}

export function getPortalHostname() {
  return normalizeHost(process.env.PORTAL_HOSTNAME || DEFAULT_PORTAL_HOSTNAME);
}

export function getPortalOrigin(requestUrl?: string | null) {
  const fallbackProtocol = process.env.NODE_ENV === "development" ? "http" : "https";

  try {
    if (requestUrl) {
      const parsed = new URL(requestUrl);
      return `${parsed.protocol}//${getPortalHostname()}`;
    }
  } catch {
    // Fall back to a generated origin below.
  }

  return `${fallbackProtocol}://${getPortalHostname()}`;
}

export function hasPortalWriteOrigin(req: Pick<Request, "headers" | "url">) {
  const origin = req.headers.get("origin");
  const portalOrigin = getPortalOrigin();
  const allowedOrigins = [portalOrigin, "https://ecofocusresearch.com", "https://www.ecofocusresearch.com"];
  if (!origin || !allowedOrigins.includes(origin)) return false;

  const originHost = new URL(origin).host;
  const allowedHosts = new Set(allowedOrigins.map((value) => new URL(value).host));
  // Netlify can expose an internal request URL. Use the first recognized
  // public host and never grant access based on an unlisted forwarded host.
  const publicHost = [
    req.headers.get("x-forwarded-host"),
    req.headers.get("host"),
    new URL(req.url).host,
  ].map((host) => (host || "").split(",")[0].trim().toLowerCase())
    .find((host) => allowedHosts.has(host));

  return publicHost ? publicHost === originHost : origin === portalOrigin;
}

export function isPortalHost(host?: string | null) {
  const normalized = normalizeHost(host);
  if (!normalized) return false;
  return normalized === getPortalHostname();
}

export function getRequestHost(headers: Headers) {
  return headers.get("x-forwarded-host") || headers.get("host") || "";
}

export function toInternalPortalPath(pathname: string) {
  if (pathname === "/") return "/portal";
  if (pathname === "/portal" || pathname.startsWith("/portal/")) return pathname;
  return `/portal${pathname}`;
}

export function toExternalPortalPath(pathname: string) {
  if (pathname === "/portal") return "/";
  if (pathname.startsWith("/portal/")) {
    const trimmed = pathname.slice("/portal".length);
    return trimmed || "/";
  }
  return pathname;
}
