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
