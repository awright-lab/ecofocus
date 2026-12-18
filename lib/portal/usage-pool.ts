import type { PortalRole } from "@/lib/portal/types";

export type UsagePool = "licensed" | "demo";

export function isUsagePool(value: unknown): value is UsagePool {
  return value === "licensed" || value === "demo";
}

export function getDashboardUsagePool(accessTag?: string | null): UsagePool {
  return accessTag?.trim().toLowerCase() === "demo" ? "demo" : "licensed";
}

export function requiresDemoAllocation(role: PortalRole) {
  return role === "client_user" || role === "agency_user" || role === "external_collaborator";
}

export function usageAllowanceTable(pool: UsagePool) {
  return pool === "demo" ? "portal_demo_usage_allowances" : "portal_usage_allowances";
}

export function usageAllocationTable(pool: UsagePool) {
  return pool === "demo" ? "portal_demo_usage_allocations" : "portal_usage_allocations";
}
