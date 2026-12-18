import Image from "next/image";
import { PortalLink } from "@/components/portal/PortalLink";
import { PreviewModeControls } from "@/components/portal/PreviewModeControls";
import { PortalSessionMenu } from "@/components/portal/PortalSessionMenu";
import { PortalSidebar } from "@/components/portal/PortalSidebar";
import type { PortalAccessContext } from "@/lib/portal/auth";
import { getPortalUnreadTicketNotificationCount } from "@/lib/portal/data";
import { isPortalDevBypassEnabled } from "@/lib/portal/dev-auth";

export function PortalShell({
  access,
  children,
}: {
  access: PortalAccessContext;
  children: React.ReactNode;
}) {
  return <PortalShellInner access={access}>{children}</PortalShellInner>;
}

async function PortalShellInner({
  access,
  children,
}: {
  access: PortalAccessContext;
  children: React.ReactNode;
}) {
  const devToolsEnabled = isPortalDevBypassEnabled();
  const showDevBypassSession = devToolsEnabled && !access.session;
  const isSupportAdmin = access.effectiveRole === "support_admin";
  const subscriberTypeLabel = access.company.subscriberType ? access.company.subscriberType.replace("_", " ") : "subscriber";
  const isCrossWorkspaceSession = access.company.id !== access.homeCompany.id;
  const showWorkspaceDirectory =
    !access.isPreviewMode &&
    (access.effectiveRole === "support_admin" || access.accessibleCompanies.length > 1);
  const supportNotificationCount = isSupportAdmin
    ? 0
    : await getPortalUnreadTicketNotificationCount(access.effectiveUser, access.company.id);

  return (
    <div className="flex min-h-screen flex-col bg-[#f5f7f6] text-slate-900">
      <a href="#portal-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-white focus:p-3">Skip to content</a>
      <header className="border-b border-emerald-950/10 bg-white">
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 sm:px-6">
          <div className="flex min-w-0 items-center gap-3 sm:gap-5">
            <PortalLink href="/portal/home" className="shrink-0 rounded-sm focus-visible:outline-emerald-700">
              <Image
                src="/images/ef-logo-3.png"
                alt="EcoFocus home"
                width={1172}
                height={264}
                sizes="120px"
                className="h-auto w-[120px]"
                priority
              />
            </PortalLink>
            <div className="flex min-w-0 items-center gap-2 border-l border-slate-200 pl-3 sm:pl-5">
              {!isSupportAdmin && access.company.logoUrl ? (
                <Image src={access.company.logoUrl} alt="" width={32} height={32} className="hidden h-8 w-8 object-contain sm:block" />
              ) : null}
              <div>
                <p className="text-sm font-semibold text-emerald-950">
                  {isSupportAdmin ? "Portal administration" : access.company.name}
                </p>
                {access.isPreviewMode ? <p className="text-xs text-slate-600">Read-only preview</p> : null}
              </div>
            </div>
          </div>

          <PortalSessionMenu
            userName={access.user.name}
            userRoleLabel={
              access.isPreviewMode
                ? `${access.effectiveRole.replace("_", " ")} preview`
                : access.user.role.replace("_", " ")
            }
            workspaceName={access.company.name}
            workspaceDescription={
              access.isPreviewMode
                ? `${access.effectiveRole.replace("_", " ")} preview · read only`
                : isSupportAdmin
                  ? "Support administration"
                  : `${access.subscription.planName} · ${subscriberTypeLabel}`
            }
            billedToName={access.billingCompany.name}
            showBilledTo={isCrossWorkspaceSession}
            showDevBypassSession={showDevBypassSession}
            hasSession={Boolean(access.session)}
          />
        </div>
      </header>

      <div className="flex flex-1 flex-col lg:flex-row">
        <PortalSidebar
          role={access.effectiveRole}
          showWorkspaceDirectory={showWorkspaceDirectory}
          supportNotificationCount={supportNotificationCount}
        />
        <main id="portal-content" className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:peer-data-[dashboard-viewer=true]:[&>div]:max-w-none">
          <div className="mx-auto max-w-[1360px]">{children}</div>
        </main>
      </div>
      <PreviewModeControls
        workspaceName={access.company.name}
        previewRole={access.previewRole}
        previewableRoles={access.previewableRoles}
        showWhenInactive={access.user.role === "support_admin" && isCrossWorkspaceSession}
      />
    </div>
  );
}
