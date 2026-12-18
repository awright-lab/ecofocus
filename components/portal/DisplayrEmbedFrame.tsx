"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { DashboardLoading } from "./DashboardLoading";
import { DisplayrSessionRenewal } from "./DisplayrSessionRenewal";
import { useDashboardUsageTracking } from "./useDashboardUsageTracking";
import { Expand, MonitorPlay, RotateCw, X } from "lucide-react";
import type { PortalDashboard } from "@/lib/portal/types";
import type { UsagePool } from "@/lib/portal/usage-pool";

const inlineViewerClassName = "flex h-[460px] flex-col overflow-hidden rounded-md border border-slate-200 bg-slate-100 lg:h-[clamp(600px,calc(100dvh-6rem),1100px)]";
const SLOW_CONNECTION_MS = 30_000;

const disconnectMessage = {
  displayrUnauthorized: "Displayr rejected the viewer session. Reconnect to sign in again.",
  displayr: "Displayr reported a connection problem.",
  gateway: "The EcoFocus dashboard connection was interrupted.",
  unknown: "The dashboard connection was interrupted.",
};
type ViewerDisconnect = keyof typeof disconnectMessage;

export function DisplayrEmbedFrame({
  dashboard,
  iframeSrc,
  isConfigured,
  isSupportAdmin = false,
  renewalOrigin = null,
  usageWorkspaceId = null,
  usageSessionId = null,
  usagePool = "licensed",
}: {
  dashboard: PortalDashboard;
  iframeSrc: string | null;
  isConfigured: boolean;
  isSupportAdmin?: boolean;
  renewalOrigin?: string | null;
  usageWorkspaceId?: string | null;
  usageSessionId?: string | null;
  usagePool?: UsagePool;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [retiredViewerSrc, setRetiredViewerSrc] = useState<string | null>(null);
  const [settledViewerSrc, setSettledViewerSrc] = useState<string | null>(null);
  const [readyViewerSrc, setReadyViewerSrc] = useState<string | null>(null);
  const [disconnectedViewer, setDisconnectedViewer] = useState<{ src: string; reason: ViewerDisconnect } | null>(null);
  const [offline, setOffline] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [legacySessionId, setLegacySessionId] = useState<string>();
  const dashboardSessionId = usageSessionId ?? legacySessionId;
  const viewerFrame = useRef<HTMLIFrameElement>(null);
  const reconnectInFlight = useRef(false);

  useEffect(() => {
    if (usageWorkspaceId && !usageSessionId) setLegacySessionId((id) => id ?? globalThis.crypto?.randomUUID?.() ?? "");
  }, [usageSessionId, usageWorkspaceId]);

  useEffect(() => {
    const updateNetworkStatus = () => setOffline(!window.navigator.onLine);
    updateNetworkStatus();
    window.addEventListener("offline", updateNetworkStatus);
    window.addEventListener("online", updateNetworkStatus);
    return () => {
      window.removeEventListener("offline", updateNetworkStatus);
      window.removeEventListener("online", updateNetworkStatus);
    };
  }, []);

  const disconnectReason = disconnectedViewer?.src === iframeSrc ? disconnectedViewer.reason : null;
  const waitingForNewSource = iframeSrc !== null && iframeSrc === retiredViewerSrc;
  const canTrackDemo = Boolean(usageSessionId && iframeSrc === readyViewerSrc && !waitingForNewSource && !disconnectReason);
  const { idleWarning, timedOut, allowanceExhausted, keepWorking } = useDashboardUsageTracking({
    dashboardId: dashboard.id,
    workspaceCompanyId: usageWorkspaceId,
    dashboardSessionId: dashboardSessionId || undefined,
    usagePool,
    enabled: Boolean(isConfigured && iframeSrc && usageWorkspaceId && dashboardSessionId !== undefined &&
      (usagePool !== "demo" || canTrackDemo)),
    viewerFrame,
    viewerOrigin: renewalOrigin,
  });
  const isModalOpen = showModal && !timedOut && !allowanceExhausted;
  const viewerLoading = iframeSrc !== null && !waitingForNewSource && iframeSrc !== settledViewerSrc;
  const connectionPending = refreshing || viewerLoading;
  const reconnecting = refreshing || (retiredViewerSrc !== null && viewerLoading);
  const showReconnect = offline || disconnectReason !== null || waitingForNewSource || reconnecting;

  useEffect(() => {
    if (connectionPending) return;
    reconnectInFlight.current = false;
    if (retiredViewerSrc && !waitingForNewSource) setRetiredViewerSrc(null);
  }, [connectionPending, retiredViewerSrc, waitingForNewSource]);

  const settleViewer = useCallback((src: string, ready = false) => {
    if (viewerFrame.current?.getAttribute("src") !== src) return;
    setSettledViewerSrc(src);
    if (ready) setReadyViewerSrc(src);
  }, []);

  const disconnectViewer = useCallback((src: string, reason: ViewerDisconnect = "unknown") => {
    if (viewerFrame.current?.getAttribute("src") !== src) return;
    setDisconnectedViewer({ src, reason });
    setSettledViewerSrc(src);
  }, []);

  function reconnect() {
    if (!iframeSrc || !showReconnect || offline || connectionPending || reconnectInFlight.current) return;
    reconnectInFlight.current = true;
    // Detach the outgoing viewer and its renewal iframe before a fresh launch.
    setRetiredViewerSrc(iframeSrc);
    startRefresh(() => router.refresh());
  }

  useEffect(() => {
    if (!isModalOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isModalOpen]);

  if (!isConfigured || !iframeSrc) {
    return (
      <div className="rounded-md border border-slate-200 bg-white p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-slate-950 px-4 py-3 text-sm text-white">
          <span>Viewer shell</span>
          <span className="text-xs text-slate-300">Dashboard configuration not assigned yet</span>
        </div>
        <div className="flex min-h-[420px] flex-col items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50 p-8 text-center xl:min-h-[560px]">
          <div className="flex h-14 w-14 items-center justify-center rounded-md bg-slate-950 text-white">
            <MonitorPlay className="h-6 w-6" />
          </div>
          <h3 className="mt-5 text-xl font-semibold text-slate-900">Displayr dashboard embed area</h3>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
            A company-scoped Displayr dashboard URL has not been assigned to this portal dashboard yet, so the portal will not render an embed.
          </p>
          <p className="mt-4 max-w-xl text-sm text-slate-500">
            Configure the company-scoped dashboard mapping in portal dashboard settings or seed `portal_dashboard_configs` in Supabase.
          </p>
        </div>
      </div>
    );
  }

  if (timedOut || allowanceExhausted) {
    return (
      <section role="status" className="rounded-md border border-amber-200 bg-amber-50 p-6">
        <h3 className="text-lg font-semibold text-slate-950">
          {allowanceExhausted ? "Demo dashboard access paused" : "Dashboard closed due to inactivity"}
        </h3>
        <p className="mt-2 text-sm text-slate-700">
          {allowanceExhausted ? "The demo hours available for this dashboard have been used. Ask your workspace admin about more demo time."
            : "Reopen the dashboard to start a new session."}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 rounded bg-emerald-800 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-900"
        >
          Reopen dashboard
        </button>
      </section>
    );
  }

  return (
    <DisplayrViewerChrome
      isSupportAdmin={isSupportAdmin}
      actions={<OpenLargeViewButton onOpen={() => setShowModal(true)} />}
    >
      {isModalOpen ? (
        <button
          type="button"
          aria-label="Close large dashboard view"
          onClick={() => setShowModal(false)}
          className="fixed inset-0 z-[139] bg-slate-950/70"
        />
      ) : null}

      <div
        className={
          isModalOpen
            ? "fixed inset-x-4 bottom-4 top-4 z-[140] flex flex-col overflow-hidden rounded-md border border-slate-200 bg-white shadow-lg"
            : inlineViewerClassName
        }
      >
        {isModalOpen ? (
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-700">Large view</p>
              <h3 className="mt-1 text-lg font-semibold text-slate-950">{dashboard.name}</h3>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="inline-flex items-center gap-2 rounded border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-rose-300 hover:text-rose-600"
              >
                <X className="h-4 w-4" />
                Close
              </button>
            </div>
          </div>
        ) : null}

        {showReconnect ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <p role="status">
              {offline ? "Your browser is offline." : reconnecting
                ? "Starting a new dashboard connection."
                : disconnectMessage[disconnectReason ?? "unknown"]}
            </p>
            <ReconnectButton onReconnect={offline || connectionPending ? undefined : reconnect} reconnecting={reconnecting} />
          </div>
        ) : null}

        {idleWarning ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <p>This dashboard will close soon due to inactivity.</p>
            <button
              type="button"
              onClick={keepWorking}
              className="rounded border border-amber-300 bg-white px-3 py-1.5 font-semibold hover:bg-amber-100"
            >
              Keep working
            </button>
          </div>
        ) : null}

        {waitingForNewSource ? (
          <DashboardReconnectPending refreshing={refreshing} />
        ) : (
          <DashboardViewer
            key={iframeSrc}
            src={iframeSrc}
            iframeRef={viewerFrame}
            name={dashboard.name}
            slug={dashboard.slug}
            renewalOrigin={renewalOrigin}
            dashboardSessionId={usageSessionId || undefined}
            disconnected={disconnectReason !== null}
            onDisconnected={disconnectViewer}
            onSettled={settleViewer}
          />
        )}
      </div>
    </DisplayrViewerChrome>
  );
}


export function DisplayrEmbedLoading({ isSupportAdmin = false }: { isSupportAdmin?: boolean }) {
  return (
    <DisplayrViewerChrome
      isSupportAdmin={isSupportAdmin}
      actions={<OpenLargeViewButton />}
    >
      <div className={inlineViewerClassName}>
        <DashboardLoading />
      </div>
    </DisplayrViewerChrome>
  );
}

function DisplayrViewerChrome({ isSupportAdmin, actions, children }: {
  isSupportAdmin: boolean;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="rounded-md border border-slate-200 bg-white p-5">
      {isSupportAdmin ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-slate-950 px-4 py-3 text-sm text-white">
          <div className="flex items-center gap-3">
            <span>Displayr embed</span>
            <span className="rounded-sm bg-white/10 px-2 py-0.5 text-xs text-slate-200">Portal-routed access</span>
          </div>
          <span className="text-xs text-slate-300">Published Displayr document rendered inside the private portal</span>
        </div>
      ) : null}

      {isSupportAdmin ? (
        <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          The EcoFocus portal controls who can reach this embed route. The dashboard content itself remains hosted and authorized by Displayr.
        </div>
      ) : null}

      <div className="mb-3 flex justify-end">{actions}</div>
      {children}
    </div>
  );
}

function OpenLargeViewButton({ onOpen }: { onOpen?: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!onOpen}
      className="inline-flex items-center gap-2 rounded border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-emerald-400 hover:text-emerald-700 disabled:opacity-60"
    >
      <Expand aria-hidden="true" className="h-4 w-4" />
      Open large view
    </button>
  );
}

function ReconnectButton({ onReconnect, reconnecting = false }: { onReconnect?: () => void; reconnecting?: boolean }) {
  return (
    <button
      type="button"
      onClick={onReconnect}
      disabled={!onReconnect || reconnecting}
      className="inline-flex items-center gap-2 rounded border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-emerald-400 hover:text-emerald-700 disabled:opacity-60"
    >
      <RotateCw aria-hidden="true" className={reconnecting ? "h-4 w-4 motion-safe:animate-spin" : "h-4 w-4"} />
      {reconnecting ? "Reconnecting…" : "Reconnect dashboard"}
    </button>
  );
}

function DashboardReconnectPending({ refreshing }: { refreshing: boolean }) {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!refreshing) return;
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), SLOW_CONNECTION_MS);
    return () => window.clearTimeout(timer);
  }, [refreshing]);

  const refreshDelayed = refreshing && slow;
  const message = refreshing ? "Reconnecting dashboard…" : "Couldn’t start a fresh dashboard connection.";

  return (
    <div className="min-h-0 flex-1">
      <DashboardLoading message={refreshDelayed ? "The dashboard connection is taking longer than usual." : message}>
        {refreshDelayed ? (
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:border-emerald-400 hover:text-emerald-700"
          >
            Reload page
          </button>
        ) : null}
      </DashboardLoading>
    </div>
  );
}

function DashboardViewer({ src, iframeRef, name, slug, renewalOrigin, dashboardSessionId, disconnected, onDisconnected, onSettled }: {
  src: string;
  iframeRef: RefObject<HTMLIFrameElement>;
  name: string;
  slug: string;
  renewalOrigin: string | null;
  dashboardSessionId?: string;
  disconnected: boolean;
  onDisconnected: (src: string, reason?: ViewerDisconnect) => void;
  onSettled: (src: string, ready?: boolean) => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!renewalOrigin) return;

    function receiveViewerStatus(event: MessageEvent) {
      if (event.origin !== renewalOrigin || event.source !== iframeRef.current?.contentWindow ||
          event.data?.type !== "ecofocus-dashboard-connection-lost" ||
          (event.data.source !== "gateway" && event.data.source !== "displayr")) return;
      const { source, reason } = event.data;
      onDisconnected(src, source === "displayr" && reason === "UPSTREAM_UNAUTHORIZED" ? "displayrUnauthorized" : source);
    }

    window.addEventListener("message", receiveViewerStatus);
    return () => window.removeEventListener("message", receiveViewerStatus);
  }, [iframeRef, onDisconnected, renewalOrigin, src]);

  // Start navigation after hydration so a fast iframe load cannot bypass React's listener.
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!mounted || loaded) return;
    const timer = window.setTimeout(() => {
      setSlow(true);
      onSettled(src);
    }, SLOW_CONNECTION_MS);
    return () => window.clearTimeout(timer);
  }, [mounted, loaded, onSettled, src]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {renewalOrigin ? <DisplayrSessionRenewal origin={renewalOrigin} dashboardSlug={slug} dashboardSessionId={dashboardSessionId} ready={loaded && !disconnected} /> : null}
      <div className="relative min-h-0 flex-1">
        <div aria-busy={!loaded} className="absolute inset-0">
          {mounted ? (
            <iframe
              ref={iframeRef}
              onLoad={(event) => {
                if (event.currentTarget !== iframeRef.current) return;
                const documentUrl = event.currentTarget.contentDocument?.URL;
                if (documentUrl === "about:blank") return;
                setLoaded(true);
                // The same-origin embed route always redirects on success.
                if (documentUrl) {
                  const url = new URL(documentUrl);
                  const portalOrigin = window.location.origin;
                  const embed = new URL(src, portalOrigin);
                  if (embed.origin === portalOrigin && embed.pathname === "/api/portal/displayr/embed" &&
                      url.origin === portalOrigin && [embed.pathname, "/login", "/portal/login"].includes(url.pathname)) {
                    onDisconnected(src);
                    return;
                  }
                }
                onSettled(src, true);
              }}
              onError={(event) => {
                if (event.currentTarget !== iframeRef.current) return;
                setLoaded(true);
                onDisconnected(src);
              }}
              title={name}
              src={src}
              className={`block h-full w-full ${loaded ? "" : "invisible"}`}
              referrerPolicy="strict-origin-when-cross-origin"
              allow="fullscreen"
              allowFullScreen
            />
          ) : null}
        </div>
        {loaded ? null : (
          <div className="absolute inset-0">
            <DashboardLoading slow={slow} />
          </div>
        )}
      </div>
    </div>
  );
}
