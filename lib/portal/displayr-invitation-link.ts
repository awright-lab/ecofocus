const ORIGIN = "https://app.displayr.com";
const PATH = "/SignUp/ConfirmEmail";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PARAMETERS = new Set([
  "iid",
  "lid",
  "sid",
  "ajs_aid",
  "firstname",
  "signed_up_by_company_admin",
  "redir",
]);

type LinkFailure = "input" | "url" | "destination" | "unexpected_parameter" | "duplicate_parameter" |
  "invitation_id" | "license_id" | "signup_id" | "analytics_id" | "admin_flag" | "redirect" | "files_redirect";

export class InvitationLinkError extends Error {
  readonly reason: LinkFailure;

  constructor(reason: LinkFailure) {
    super("Invalid Displayr invitation link");
    this.reason = reason;
  }
}

/** Structural validation only: does not authenticate mail, bind a recipient, or visit the URL. */
export function inspectDisplayrInvitationLink(
  raw: string,
  expectedCompanyId: string,
) {
  if (
    typeof raw !== "string" ||
    raw.length > 8192 ||
    /[\s\\]/.test(raw) ||
    !/^[1-9][0-9]{0,15}$/.test(expectedCompanyId)
  )
    throw new InvitationLinkError("input");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new InvitationLinkError("url");
  }
  if (
    url.origin !== ORIGIN ||
    url.pathname !== PATH ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new InvitationLinkError("destination");
  for (const key of url.searchParams.keys()) {
    if (!PARAMETERS.has(key)) throw new InvitationLinkError("unexpected_parameter");
    if (url.searchParams.getAll(key).length !== 1) throw new InvitationLinkError("duplicate_parameter");
  }
  for (const [key, reason] of [["iid", "invitation_id"], ["lid", "license_id"], ["sid", "signup_id"]] as const) {
    if (!UUID.test(url.searchParams.get(key) || "")) throw new InvitationLinkError(reason);
  }
  if (
    url.searchParams.has("ajs_aid") &&
    !UUID.test(url.searchParams.get("ajs_aid") || "")
  )
    throw new InvitationLinkError("analytics_id");
  if (url.searchParams.get("signed_up_by_company_admin") !== "True")
    throw new InvitationLinkError("admin_flag");
  const redirect = url.searchParams.get("redir");
  // Accept only the observed relative destination, never an arbitrary post-activation redirect.
  if (redirect !== `/MyReports?company_id=${expectedCompanyId}`)
    throw new InvitationLinkError(redirect === `/Files?company_id=${expectedCompanyId}` ? "files_redirect" : "redirect");
  return {
    origin: ORIGIN,
    path: PATH,
    companyId: expectedCompanyId,
    parameterNames: [...url.searchParams.keys()].sort(),
    recipientVerified: false as const,
    activated: false as const,
  };
}
