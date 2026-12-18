export const DASHBOARD_IDLE_TIMEOUT_MINUTES = 5;

const DASHBOARD_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isDashboardSessionId(value: unknown): value is string {
  return typeof value === "string" && DASHBOARD_SESSION_ID.test(value);
}
