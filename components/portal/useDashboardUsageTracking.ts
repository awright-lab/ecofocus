"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { DASHBOARD_IDLE_TIMEOUT_MINUTES } from "@/lib/portal/dashboard-session";
import type { UsagePool } from "@/lib/portal/usage-pool";

const IDLE_TIMEOUT_MS = DASHBOARD_IDLE_TIMEOUT_MINUTES * 60_000;
const IDLE_WARNING_MS = 2 * 60_000;
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

function postUsage(path: string, data: Record<string, unknown>, onExhausted?: () => void) {
  const body = JSON.stringify(data);
  try {
    if (!onExhausted && navigator.sendBeacon?.(path, new Blob([body], { type: "application/json" }))) return;
  } catch {
    // Fall back to a keepalive request when the browser cannot queue a beacon.
  }
  void fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true,
  }).then(async (response) => {
    if (onExhausted && response.ok && (await response.json()).usageExhausted === true) onExhausted();
  }).catch(() => {});
}

export function useDashboardUsageTracking({
  dashboardId,
  workspaceCompanyId,
  dashboardSessionId,
  usagePool = "licensed",
  enabled,
  viewerFrame,
  viewerOrigin,
}: {
  dashboardId: string;
  workspaceCompanyId: string | null;
  dashboardSessionId?: string;
  usagePool?: UsagePool;
  enabled: boolean;
  viewerFrame: RefObject<HTMLIFrameElement | null>;
  viewerOrigin: string | null;
}) {
  const [idleWarning, setIdleWarning] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [allowanceExhausted, setAllowanceExhausted] = useState(false);
  const keepWorking = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled || !workspaceCompanyId) return;

    const scope = { dashboardId, workspaceCompanyId, dashboardSessionId };
    const startedAt = Date.now();
    let totalMinutesSent = 0;
    let lastActivityAt = startedAt;
    let deadline = startedAt + IDLE_TIMEOUT_MS;
    let idleTimer = 0;
    let warned = false;
    let ended = false;

    function stopForAllowance() {
      if (ended) return;
      ended = true;
      window.clearInterval(usageTimer);
      window.clearTimeout(idleTimer);
      setIdleWarning(false);
      setAllowanceExhausted(true);
    }

    function flushUsage(forceRemainder = false) {
      if (ended) return;
      const through = Math.min(Date.now(), deadline);
      const elapsedMs = through - startedAt;
      // Measure from the visit start so delayed checkpoints keep their partial minutes.
      let minutesTracked = Math.floor(elapsedMs / 60_000) - totalMinutesSent;
      if (forceRemainder && minutesTracked === 0 && elapsedMs >= 30_000 && totalMinutesSent === 0) {
        minutesTracked = 1;
      }
      if (minutesTracked <= 0) return;

      totalMinutesSent += minutesTracked;
      postUsage("/api/portal/usage", {
        ...scope,
        eventType: "viewer_session",
        // Demo sends the cumulative total so out-of-order requests cannot charge twice.
        minutesTracked: usagePool === "demo" ? totalMinutesSent : minutesTracked,
        notes: `Dashboard session recorded for ${minutesTracked} minute${minutesTracked === 1 ? "" : "s"}.`,
      }, usagePool === "demo" && !forceRemainder ? stopForAllowance : undefined);
    }

    function expire(now: number) {
      flushUsage(true);
      ended = true;
      window.clearInterval(usageTimer);
      window.clearTimeout(idleTimer);
      setIdleWarning(false);
      setTimedOut(true);
      if (dashboardSessionId) {
        postUsage("/api/portal/usage/timeout", { ...scope, overdueMs: now - deadline });
      }
    }

    function checkIdle() {
      window.clearTimeout(idleTimer);
      if (ended) return;
      const now = Date.now();
      const remaining = deadline - now;
      if (remaining <= 0) {
        expire(now);
        return;
      }
      if (!warned && remaining <= IDLE_WARNING_MS) {
        warned = true;
        setIdleWarning(true);
      }
      idleTimer = window.setTimeout(checkIdle, warned ? remaining : remaining - IDLE_WARNING_MS);
    }

    function registerActivity() {
      if (ended || document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now >= deadline) {
        expire(now);
        return;
      }
      if (!warned && now - lastActivityAt < 1000) return;
      lastActivityAt = now;
      deadline = now + IDLE_TIMEOUT_MS;
      if (warned) {
        warned = false;
        setIdleWarning(false);
      }
      checkIdle();
    }

    function portalActivity(event: Event) {
      if (event.isTrusted) registerActivity();
    }

    function dashboardActivity(event: MessageEvent) {
      if (viewerOrigin && event.origin === viewerOrigin && event.source === viewerFrame.current?.contentWindow &&
          event.data?.type === "ecofocus-dashboard-activity") registerActivity();
    }

    function beforePageHides() {
      checkIdle();
      flushUsage(true);
    }

    function visibilityChanged() {
      if (document.visibilityState === "hidden") beforePageHides();
      else checkIdle();
    }

    const usageTimer = window.setInterval(() => {
      checkIdle();
      flushUsage();
    }, 60_000);
    keepWorking.current = registerActivity;
    checkIdle();
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, portalActivity, { passive: true });
    window.addEventListener("message", dashboardActivity);
    window.addEventListener("pagehide", beforePageHides);
    document.addEventListener("visibilitychange", visibilityChanged);

    return () => {
      window.clearInterval(usageTimer);
      window.clearTimeout(idleTimer);
      keepWorking.current = null;
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, portalActivity);
      window.removeEventListener("message", dashboardActivity);
      window.removeEventListener("pagehide", beforePageHides);
      document.removeEventListener("visibilitychange", visibilityChanged);
      flushUsage(true);
      ended = true;
    };
  }, [dashboardId, dashboardSessionId, enabled, usagePool, viewerFrame, viewerOrigin, workspaceCompanyId]);

  return { idleWarning, timedOut, allowanceExhausted, keepWorking: () => keepWorking.current?.() };
}
