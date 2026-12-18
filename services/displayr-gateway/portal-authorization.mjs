import { setTimeout as delay } from "node:timers/promises";
import { AUTHORIZATION_UNAVAILABLE } from "../../experiments/displayr-gateway/gateway.mjs";
import { viewerKey } from "./permission-worker.mjs";

const CALLBACK_ATTEMPT_TIMEOUT_MS = 4000;
const CALLBACK_BUDGET_MS = 8200;
const CALLBACK_RETRY_DELAY_MS = 150;
const CALLBACK_DENIAL_REASONS = new Set([
  "CALLBACK_ORIGIN_PRESENT",
  "CALLBACK_SECRET_MISSING",
  "CALLBACK_SECRET_TOO_SHORT",
  "CALLBACK_AUTHORIZATION_MISSING",
  "CALLBACK_CREDENTIAL_MISMATCH",
]);

function unavailable(stage, reason, status, retry = true) {
  return { decision: AUTHORIZATION_UNAVAILABLE, stage, reason, status, retry };
}

export function createPortalAuthorization({ callback, callbackSecret, viewers, send = fetch, logger = console }) {
  const headers = {
    "Content-Type": "application/json",
    "X-Ecofocus-Gateway-Authorization": `Bearer ${callbackSecret}`,
    Authorization: `Bearer ${callbackSecret}`,
  };

  async function requestDecision(body, signal) {
    let response;
    try {
      // Inspect redirects as responses and never forward callback credentials.
      response = await send(callback, { method: "POST", redirect: "manual", headers, body, signal });
    } catch {
      return unavailable("request", signal.aborted ? "CALLBACK_TIMEOUT" : "CALLBACK_TRANSPORT_FAILED", null);
    }

    const { status } = response;
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (status === 408 || status >= 500) return unavailable("response", "CALLBACK_HTTP_UNAVAILABLE", status);
      if (status === 429) return unavailable("response", "CALLBACK_RATE_LIMITED", status, false);
      if (status < 400) return unavailable("response", "CALLBACK_RESPONSE_INVALID", status, false);

      const reportedReason = response.headers.get("x-ecofocus-callback-error");
      const reason = CALLBACK_DENIAL_REASONS.has(reportedReason) ? reportedReason : "CALLBACK_DENIED";
      return { decision: null, stage: "response", reason, status };
    }

    let decision;
    try {
      decision = await response.json();
    } catch (error) {
      if (signal.aborted) return unavailable("response_body", "CALLBACK_TIMEOUT", status);
      return unavailable("response_body", error instanceof SyntaxError ? "CALLBACK_RESPONSE_INVALID" : "CALLBACK_BODY_READ_FAILED", status);
    }

    if (!decision || typeof decision !== "object" || Array.isArray(decision) ||
        typeof decision.userId !== "string" || !decision.userId || !Number.isFinite(decision.expiresAt) ||
        typeof decision.dashboardPath !== "string" || !Array.isArray(decision.documentIds)) {
      return unavailable("response_body", "CALLBACK_RESPONSE_INVALID", status);
    }

    const viewer = viewers.get(decision.userId);
    if (!viewer || typeof viewer.email !== "string" ||
        (decision.viewerKey && decision.viewerKey !== viewerKey(viewer.email))) {
      return { decision: null, stage: "viewer_mapping", reason: "CALLBACK_VIEWER_MAPPING_REJECTED", status };
    }
    return { decision, status };
  }

  return async (scope) => {
    const startedAt = performance.now();
    const body = JSON.stringify({ ...scope, callbackSecret });

    for (const attempt of [1, 2]) {
      const remainingMs = Math.floor(CALLBACK_BUDGET_MS - (performance.now() - startedAt));
      if (remainingMs <= 0) break;

      const signal = AbortSignal.timeout(Math.min(CALLBACK_ATTEMPT_TIMEOUT_MS, remainingMs));
      const result = await requestDecision(body, signal);
      const elapsedMs = Math.min(CALLBACK_BUDGET_MS, Math.round(performance.now() - startedAt));
      if (result.reason) {
        logger.warn("[displayr-gateway] portal callback", {
          stage: result.stage, reason: result.reason, status: result.status, attempt, elapsedMs,
        });
      } else if (attempt === 2) {
        logger.info("[displayr-gateway] portal callback", {
          stage: "response", reason: "CALLBACK_RECOVERED", status: result.status, attempt, elapsedMs,
        });
      }

      if (!result.retry || attempt === 2 || elapsedMs + CALLBACK_RETRY_DELAY_MS >= CALLBACK_BUDGET_MS) return result.decision;
      await delay(CALLBACK_RETRY_DELAY_MS);
    }
    return AUTHORIZATION_UNAVAILABLE;
  };
}
