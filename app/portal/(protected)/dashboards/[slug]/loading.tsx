import { DisplayrEmbedLoading } from "@/components/portal/DisplayrEmbedFrame";

export default function LoadingDashboardPage() {
  return (
    <div className="space-y-6">
      <div aria-hidden="true" className="rounded-md border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
          <div className="w-full max-w-2xl">
            <div className="h-4 w-28 rounded-sm bg-slate-100" />
            <div className="mt-2 h-8 w-64 max-w-full rounded-sm bg-slate-200" />
            <div className="mt-3 h-7 w-96 max-w-full rounded-sm bg-slate-100" />
          </div>
          <div className="flex max-w-xl flex-wrap gap-3 xl:justify-end">
            <div className="h-[38px] w-40 rounded border border-slate-200 bg-slate-50" />
            <div className="h-[38px] w-24 rounded border border-slate-200 bg-slate-50" />
            <div className="h-[38px] w-32 rounded border border-slate-200 bg-slate-50" />
            <div className="h-[38px] w-24 rounded border border-slate-200 bg-slate-50" />
          </div>
        </div>
      </div>
      <DisplayrEmbedLoading />
    </div>
  );
}
