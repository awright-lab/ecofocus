import Link from "next/link";
import { ArrowRight, Bell } from "lucide-react";
import { requirePortalAccess } from "@/lib/portal/auth";
import { getPortalArticles, getPortalUnreadTicketNotificationCount } from "@/lib/portal/data";
import { buildPortalMetadata } from "@/lib/portal/metadata";

export const metadata = buildPortalMetadata(
  "Support",
  "Private support hub for the EcoFocus portal.",
);

const categories = ["Login or access", "Dashboard navigation", "Chart exports", "Data questions", "Bug reports", "Feature requests"];

export default async function PortalSupportPage() {
  const access = await requirePortalAccess("/portal/support");
  const articles = getPortalArticles().slice(0, 4);
  const supportNotificationCount =
    access.effectiveRole === "support_admin"
      ? 0
      : await getPortalUnreadTicketNotificationCount(access.effectiveUser, access.company.id);

  return (
    <div className="space-y-5">
      <section className="rounded-md border border-slate-200 bg-white px-5 py-5 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight text-emerald-950">Support</h1>
            <p className="mt-1.5 text-sm text-slate-600">
              {access.isPreviewMode
                ? "Read-only workspace preview. Request submission is disabled."
                : "Get help with dashboards, exports, or data questions."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/portal/support/tickets" className="inline-flex items-center gap-2 rounded border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-emerald-700">
              View requests
              {supportNotificationCount > 0 ? (
                <span aria-label={`${supportNotificationCount} unread updates`} className="inline-flex items-center gap-1 rounded bg-rose-50 px-1.5 py-0.5 text-xs font-semibold text-rose-800">
                  <Bell aria-hidden="true" className="h-3 w-3" />
                  {supportNotificationCount > 9 ? "9+" : supportNotificationCount}
                </span>
              ) : null}
            </Link>
            {!access.isPreviewMode ? (
              <Link href="/portal/support/new" className="rounded bg-emerald-800 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-950 focus-visible:outline-emerald-700">
                Start a support request
              </Link>
            ) : null}
          </div>
        </div>
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[1.15fr_0.85fr]">
        <section className="rounded-md border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4 sm:px-6">
            <h2 className="text-lg font-semibold text-emerald-950">Helpful articles</h2>
            <Link href="/portal/help" className="rounded text-sm font-semibold text-emerald-800 hover:underline focus-visible:outline-emerald-700">
              Browse help
            </Link>
          </div>
          <ul className="divide-y divide-slate-200">
            {articles.map((article) => (
              <li key={article.id}>
                <Link href={`/portal/help/${article.slug}`} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-emerald-50/50 focus-visible:outline-emerald-700 sm:px-6">
                  <div>
                    <p className="text-xs font-medium text-slate-600">{article.category}</p>
                    <h3 className="mt-1 text-sm font-semibold text-emerald-950">{article.title}</h3>
                    <p className="mt-1 text-sm leading-5 text-slate-600">{article.summary}</p>
                  </div>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-800" />
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-md border border-slate-200 bg-white">
          <div className="px-5 py-4 sm:px-6">
            <h2 className="text-lg font-semibold text-emerald-950">Before you submit</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Include the dashboard name, what you were trying to do, what happened, and any deadline.
              The EcoFocus team uses those details to route your request.
            </p>
          </div>
          <div className="border-t border-slate-200 px-5 py-4 sm:px-6">
            <h3 className="text-sm font-semibold text-emerald-950">Common request types</h3>
            <ul className="mt-2 grid list-disc gap-x-6 gap-y-1.5 pl-4 text-sm text-slate-600 sm:grid-cols-2">
              {categories.map((category) => <li key={category}>{category}</li>)}
            </ul>
          </div>
        </section>
      </div>
    </div>
  );
}
