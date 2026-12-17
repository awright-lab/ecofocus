import { headers } from "next/headers";
import { PortalNavigationProvider } from "@/components/portal/PortalLink";
import { PortalShell } from "@/components/portal/PortalShell";
import { ProtectedRoute } from "@/components/portal/ProtectedRoute";
import { getRequestHost, isPortalHost } from "@/lib/portal/host";

export const dynamic = "force-dynamic";

export default async function ProtectedPortalLayout({ children }: { children: React.ReactNode }) {
  const canonicalPaths = isPortalHost(getRequestHost(await headers()));

  return (
    <ProtectedRoute redirectTarget="/portal/home">
      {(access) => (
        <PortalNavigationProvider canonicalPaths={canonicalPaths}>
          <PortalShell access={access}>{children}</PortalShell>
        </PortalNavigationProvider>
      )}
    </ProtectedRoute>
  );
}
