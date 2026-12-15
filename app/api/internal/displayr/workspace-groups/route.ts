import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getServiceSupabase } from "@/lib/supabase/server";

const displayrId = /^[1-9][0-9]{0,15}$/;
const leaseId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const terminalReasons = new Set(["group_ownership_unconfirmed", "group_form_unavailable"]);
const noStore = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

function readFormStructure(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const structure: Record<string, number | boolean> = {};
  for (const key of ["forms", "controls", "visibleControls", "iframes", "blockedScripts", "blockedReads"]) {
    const count = input[key];
    if (typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 1000) {
      structure[key] = count;
    }
  }
  for (const key of ["titleHasGroup", "bodyHasGroup", "accessDenied", "bodyHasLogin"]) {
    const flag = input[key];
    if (typeof flag === "boolean") structure[key] = flag;
  }
  return structure;
}

function readGroupFormInspection(report: any) {
  const stages = ["browser", "directory", "form_get", "form", "submit", "adapter"];
  if (!report || !stages.includes(report.stage)) return null;

  const identifier = (value: unknown): value is string =>
    typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_.\[\]-]{0,63}$/.test(value) && !/\d{3}/.test(value);
  const identifiers = (values: unknown) => Array.isArray(values) ? values.filter(identifier).slice(0, 32) : [];
  const route = (value: any) =>
    typeof value?.path === "string" && /^\/(?:[A-Za-z]+\/)*[A-Za-z]+\/?$/.test(value.path) &&
    value.path.length <= 96 && /group/i.test(value.path)
      ? { path: value.path, parameterNames: identifiers(value.parameterNames) }
      : null;
  const status = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599
    ? value : null;
  const directory = report.directory;
  const form = report.form;
  const submission = report.submit;
  const adapter = report.adapter;
  const fields = Array.isArray(form?.fields) ? form.fields.slice(0, 32).filter(Boolean).map((field: any) => ({
    name: identifier(field.name) ? field.name : "",
    id: identifier(field.id) ? field.id : "",
    type: ["text", "hidden", "checkbox", "textarea", "radio", "select-one", "select-multiple", "submit", "button"].includes(field.type)
      ? field.type : "other",
    label: ["group", "notes", "explore"].includes(field.label) ? field.label : "other",
    ...(typeof field.checked === "boolean" ? { checked: field.checked } : {}),
  })) : [];
  const fieldNames = identifiers(submission?.fieldNames);
  const fixedValues = ["", "0", "1", "true", "false", "True", "False", "on", "off", 0, 1, true, false];
  const fixedDefaults = Object.fromEntries(Object.entries(submission?.fixedDefaults ?? {})
    .filter(([key, values]) => fieldNames.includes(key) && !/token|secret|csrf/i.test(key) &&
      Array.isArray(values) && values.length <= 4 && values.every((value) => fixedValues.includes(value))));
  return {
    stage: report.stage,
    directory: directory ? {
      httpStatus: status(directory.httpStatus),
      scopeVerified: directory.scopeVerified === true,
      editRoutes: Array.isArray(directory.editRoutes) ? directory.editRoutes.slice(0, 5).map(route).filter(Boolean) : [],
      newGroupRoute: route(directory.newGroupRoute),
      layout: directory.layout ? {
        groupTables: Number.isInteger(directory.layout.groupTables) && directory.layout.groupTables >= 0 ? Math.min(directory.layout.groupTables, 20) : null,
        builtIns: Number.isInteger(directory.layout.builtIns) && directory.layout.builtIns >= 0 ? Math.min(directory.layout.builtIns, 3) : null,
        nameHeaderPresent: directory.layout.nameHeaderPresent === true,
        filterPresent: directory.layout.filterPresent === true,
      } : null,
      readback: directory.readback ? {
        detailsHttpStatus: status(directory.readback.detailsHttpStatus),
        membersHttpStatus: status(directory.readback.membersHttpStatus),
        nameMatches: directory.readback.nameMatches === true,
        notesPresent: directory.readback.notesPresent === true,
        explorePresent: directory.readback.explorePresent === true,
        membersArray: directory.readback.membersArray === true,
      } : null,
    } : null,
    form: form ? {
      httpStatus: status(form.httpStatus),
      scopeVerified: form.scopeVerified === true,
      headingPresent: form.headingPresent === true,
      savePresent: form.savePresent === true,
      draftFound: form.draftFound === true,
      exploreChecked: form.exploreChecked === true,
      saveEnabled: form.saveEnabled === true,
      method: ["get", "post", "dialog", "none", "other"].includes(form.method) ? form.method : "other",
      action: route(form.action),
      structure: readFormStructure(form.structure),
      fields,
    } : null,
    submit: submission ? {
      method: ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(submission.method) ? submission.method : "OTHER",
      route: route(submission.route),
      encoding: ["form", "multipart", "json"].includes(submission.encoding) ? submission.encoding : "other",
      companyPresent: submission.companyPresent === true,
      companyMatches: submission.companyMatches === true,
      explorePresent: submission.explorePresent === true,
      exploreOn: submission.exploreOn === true,
      fieldNames,
      fixedDefaults,
    } : null,
    adapter: adapter ? {
      directoryAvailable: adapter.directoryAvailable === true,
      groupReadbackVerified: adapter.groupReadbackVerified === true,
      checkedSubmissionMatched: adapter.checkedSubmissionMatched === true,
    } : null,
  };
}

export async function POST(req: NextRequest) {
  const secret = process.env.DISPLAYR_PERMISSION_SYNC_SECRET || "";
  const actual = Buffer.from(req.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (
    req.headers.has("origin") ||
    secret.length < 32 ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  ) return json({ error: "Denied" }, 401);

  const companyId = process.env.DISPLAYR_SYNC_COMPANY_ID || "";
  if (!displayrId.test(companyId)) {
    return json({ error: "Workspace group provisioning is unavailable." }, 503);
  }

  let body;
  try {
    const raw = await req.text();
    if (raw.length > 4000) return json({ error: "Invalid request" }, 413);
    body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return json({ error: "Invalid request" }, 400);
  }
  if (body.operation === "inspect_form") {
    const report = readGroupFormInspection(body.report);
    if (!report) return json({ error: "Invalid form inspection" }, 400);
    console.info("[displayr-workspace-groups] direct form inspection " + JSON.stringify(report));
    return json({ accepted: true });
  }
  if (process.env.DISPLAYR_WORKSPACE_GROUPS_ENABLED !== "true") {
    return body.operation === "claim"
      ? json({ job: null })
      : json({ error: "Workspace group provisioning is unavailable." }, 503);
  }

  try {
    const db = getServiceSupabase();
    if (body.operation === "claim") {
      const { data, error } = await db.rpc("portal_displayr_claim_workspace_group", {
        p_displayr_company_id: companyId,
      });
      if (error) throw new Error();
      const row = data?.[0];
      if (!row) return json({ job: null });

      const reservedNames: string[] = [];
      if (!row.create_attempted_at) {
        for (let offset = 0; ; offset += 500) {
          const result = await db
            .from("portal_displayr_workspace_groups")
            .select("reserved_name")
            .eq("displayr_company_id", companyId)
            .neq("workspace_id", row.workspace_id)
            .not("reserved_name", "is", null)
            .order("workspace_id")
            .range(offset, offset + 499);
          if (result.error) throw new Error();
          reservedNames.push(...result.data.map((group) => group.reserved_name));
          if (result.data.length < 500) break;
        }
      }
      return json({
        job: {
          workspaceId: row.workspace_id,
          workspaceName: row.workspace_name,
          displayrCompanyId: companyId,
          ownerMarker: row.owner_marker,
          reservedName: row.reserved_name,
          createAttempted: Boolean(row.create_attempted_at),
          leaseId: row.lease_id,
          reservedNames,
        },
      });
    }

    if (
      typeof body.workspaceId !== "string" || !body.workspaceId || body.workspaceId.length > 160 ||
      typeof body.leaseId !== "string" || !leaseId.test(body.leaseId)
    ) return json({ error: "Invalid job" }, 400);

    const args = {
      p_workspace_id: body.workspaceId,
      p_lease_id: body.leaseId,
      p_displayr_company_id: companyId,
    };
    const call = async (name: string, extra: Record<string, string | null> = {}) => {
      const { data, error } = await db.rpc(name, { ...args, ...extra });
      if (error) throw new Error();
      return json({ accepted: data === true });
    };

    switch (body.operation) {
      case "permit":
        if (
          typeof body.groupName !== "string" || !body.groupName ||
          body.groupName.length > 200 || body.groupName !== body.groupName.trim() ||
          /[\u0000-\u001f\u007f]/.test(body.groupName)
        ) return json({ error: "Invalid group name" }, 400);
        return await call("portal_displayr_permit_workspace_group", {
          p_group_name: body.groupName,
        });
      case "finish": {
        const hasGroup = typeof body.groupId === "string" && displayrId.test(body.groupId);
        const hasReason = typeof body.reason === "string" && terminalReasons.has(body.reason);
        if (
          !(hasGroup && body.reason == null) &&
          !(hasReason && body.groupId == null)
        ) return json({ error: "Invalid group outcome" }, 400);
        return await call("portal_displayr_finish_workspace_group", {
          p_group_id: hasGroup ? body.groupId : null,
          p_reason: hasReason ? body.reason : null,
        });
      }
      case "release":
        return await call("portal_displayr_release_workspace_group");
      default:
        return json({ error: "Invalid operation" }, 400);
    }
  } catch {
    return json({ error: "Workspace group provisioning is unavailable." }, 503);
  }
}
