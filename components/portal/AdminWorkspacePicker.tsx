"use client";

import { useId, useMemo, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, Search } from "lucide-react";

type WorkspaceOption = {
  id: string;
  name: string;
  subtitle: string;
};

export function AdminWorkspacePicker({
  companies,
  selectedCompanyId,
  compact = false,
  description = "Search across all client and internal workspaces, then choose the one whose dashboard access you want to edit.",
}: {
  companies: WorkspaceOption[];
  selectedCompanyId: string;
  description?: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isOpen, setIsOpen] = useState(false);
  const optionsId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [isPending, startTransition] = useTransition();

  const selectedCompany = companies.find((company) => company.id === selectedCompanyId) || companies[0] || null;
  const filteredCompanies = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return companies;

    return companies.filter((company) => {
      return (
        company.name.toLowerCase().includes(normalizedQuery) ||
        company.id.toLowerCase().includes(normalizedQuery) ||
        company.subtitle.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [companies, query]);

  function openCompany(companyId: string) {
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.set("company", companyId);
    nextParams.delete("start");
    nextParams.delete("end");
    nextParams.delete("user");
    startTransition(() => {
      router.push(`${pathname}?${nextParams.toString()}`);
    });
    setIsOpen(false);
  }

  return (
    <div className={compact ? "w-full sm:w-[18rem]" : "rounded-md border border-slate-200 bg-white p-6"}>
      {!compact ? <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h3 className="text-lg font-semibold text-slate-950">Workspace selection</h3>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            {description}
          </p>
        </div>
        <div className="text-sm text-slate-600">
          {companies.length} workspaces
        </div>
      </div> : null}

      <div
        className={compact ? "relative" : "relative mt-5"}
        onKeyDown={(event) => {
          if (event.key === "Escape" && isOpen) {
            event.stopPropagation();
            setIsOpen(false);
            triggerRef.current?.focus();
          }
        }}
      >
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setIsOpen((current) => !current)}
          aria-expanded={isOpen}
          aria-controls={isOpen ? optionsId : undefined}
          disabled={!companies.length}
          className={`flex w-full items-center justify-between gap-3 border border-slate-300 bg-white text-left transition hover:border-emerald-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700 ${compact ? "rounded px-3 py-2" : "rounded px-4 py-3"}`}
        >
          <div>
            <p className="text-xs font-medium text-slate-600">{compact ? "Company workspace" : "Editing workspace"}</p>
            <p className="mt-1 text-base font-semibold text-slate-950">{selectedCompany?.name || "Select workspace"}</p>
            {!compact && selectedCompany ? <p className="mt-1 text-sm text-slate-600">{selectedCompany.subtitle}</p> : null}
          </div>
          <ChevronDown className={`h-5 w-5 text-slate-500 transition ${isOpen ? "rotate-180" : ""}`} />
        </button>

        {isOpen ? (
          <div id={optionsId} className="absolute inset-x-0 top-[calc(100%+6px)] z-20 rounded-md border border-slate-200 bg-white p-3 shadow-lg">
            <label className="flex items-center gap-2 rounded border border-slate-300 px-3 py-2 text-sm text-slate-600 focus-within:outline focus-within:outline-2 focus-within:outline-tealbrand-700">
              <Search className="h-4 w-4 text-slate-400" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by workspace name or ID"
                aria-label="Search company workspaces"
                className="w-full bg-transparent outline-none"
              />
            </label>

            <div className="mt-2 max-h-80 divide-y divide-slate-200 overflow-y-auto">
              {filteredCompanies.map((company) => {
                const isSelected = company.id === selectedCompanyId;
                return (
                  <button
                    key={company.id}
                    type="button"
                    onClick={() => openCompany(company.id)}
                    aria-current={isSelected ? "true" : undefined}
                    className={`w-full border-l-2 px-3 py-2.5 text-left text-sm focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-tealbrand-700 ${
                      isSelected
                        ? "border-tealbrand-600 bg-emerald-50"
                        : "border-transparent hover:bg-slate-50"
                    }`}
                  >
                    <p className="font-semibold text-slate-900">{company.name}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{company.subtitle}</p>
                    {!compact ? <p className="mt-1 text-sm text-slate-600">{company.id}</p> : null}
                  </button>
                );
              })}
            </div>

            {!filteredCompanies.length ? (
              <div className="mt-4 rounded-md bg-slate-50 p-4 text-sm text-slate-600">
                No workspaces match this search yet.
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {isPending ? <p role="status" className="mt-2 text-xs text-emerald-800">Loading workspace…</p> : null}
    </div>
  );
}
