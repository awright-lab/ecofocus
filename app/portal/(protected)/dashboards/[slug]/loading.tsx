import { DashboardLoading } from "@/components/portal/DashboardLoading";

export default function LoadingDashboardPage() {
  return (
    <div className="h-[460px] overflow-hidden rounded-md border border-slate-200 xl:h-[560px]">
      <DashboardLoading />
    </div>
  );
}
