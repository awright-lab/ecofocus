import Image from "next/image";
import type { ReactNode } from "react";

export function DashboardLoading({ slow = false, message, children }: {
  slow?: boolean;
  message?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 bg-[#f5f7f6] p-6 text-center">
      <Image src="/images/ef-logo-3.png" width={1172} height={264} sizes="144px" alt="" className="h-auto w-36" />
      <div aria-hidden="true" className="flex h-7 items-end gap-1.5 text-tealbrand-700">
        <span className="h-3 w-1.5 rounded-sm bg-current motion-safe:animate-pulse" />
        <span className="h-5 w-1.5 rounded-sm bg-current motion-safe:animate-pulse motion-safe:[animation-delay:160ms]" />
        <span className="h-7 w-1.5 rounded-sm bg-current motion-safe:animate-pulse motion-safe:[animation-delay:320ms]" />
      </div>
      <p role="status" className="text-sm font-medium text-slate-700">
        {message ?? (slow ? "This dashboard is taking longer than usual to load." : "Loading dashboard…")}
      </p>
      {children}
    </div>
  );
}
