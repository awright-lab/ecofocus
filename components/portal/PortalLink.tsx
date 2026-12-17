"use client";

import Link, { useLinkStatus } from "next/link";
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { toExternalPortalPath } from "@/lib/portal/host";

const CanonicalPortalPaths = createContext(false);

export function PortalNavigationProvider({ canonicalPaths, children }: { canonicalPaths: boolean; children: ReactNode }) {
  return <CanonicalPortalPaths.Provider value={canonicalPaths}>{children}</CanonicalPortalPaths.Provider>;
}

export function PortalLink({ href, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href: string }) {
  const canonicalPaths = useContext(CanonicalPortalPaths);
  return <Link {...props} href={canonicalPaths ? toExternalPortalPath(href) : href} />;
}

export function PortalLinkIcon({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();

  return (
    <span role="status" className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
      {pending ? (
        <>
          <LoaderCircle aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />
          <span className="sr-only">Loading page</span>
        </>
      ) : children}
    </span>
  );
}
