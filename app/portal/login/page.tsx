import LoginForm from "@/app/login/LoginForm";
import { buildPortalMetadata } from "@/lib/portal/metadata";

export const metadata = buildPortalMetadata(
  "Portal Login",
  "Secure sign-in entry for the private EcoFocus support and data portal.",
);

export default async function PortalLoginPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) || {};
  const redirectParam = params.redirect;
  const redirect = Array.isArray(redirectParam) ? redirectParam[0] : redirectParam || "/portal/home";
  const emailParam = params.email;
  const email = Array.isArray(emailParam) ? emailParam[0] : emailParam || "";
  const inviteParam = params.invite;
  const invite = Array.isArray(inviteParam) ? inviteParam[0] : inviteParam;

  return (
    <div className="min-h-screen bg-[#f4f8f7] px-4 py-10 sm:px-6">
      <div className="mx-auto grid max-w-6xl gap-8 lg:grid-cols-[1.05fr_0.95fr]">
        <section className="rounded-md bg-[#102d2a] p-8 text-white sm:p-10">
          <p className="text-[11px] font-semibold uppercase tracking-[0.26em] text-emerald-200">EcoFocus client portal</p>
          <h1 className="mt-4 max-w-xl text-4xl font-semibold leading-tight">
            Your dashboards and support, all in one place.
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-emerald-50/85">
            Sign in to access licensed dashboards, review usage, and stay on top of support requests for your workspace.
          </p>

          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            {[
              "Licensed dashboards",
              "Usage and access overview",
              "Support requests and updates",
              "Account and billing insights",
            ].map((item) => (
              <div key={item} className="rounded-md border border-white/15 bg-white/10 px-4 py-4 text-sm text-white/90">
                {item}
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-md border border-slate-200 bg-white p-4 sm:p-6">
          <LoginForm redirect={redirect} initialEmail={email} />
          {invite === "1" ? (
            <div className="px-4 pb-4 text-sm text-emerald-700 sm:px-0">
              Your company has prepared portal access for this email. Sign in with the same work email to activate your account.
            </div>
          ) : null}
          {params.error === "auth_callback_failed" ? (
            <div className="px-4 pb-4 text-sm text-rose-600 sm:px-0">
              Sign-in failed. Please try again or reset your password if the issue persists.
            </div>
          ) : null}
          {params.error === "not_provisioned" ? (
            <div className="px-4 pb-4 text-sm text-rose-600 sm:px-0">
              This email address is not yet set up for the EcoFocus portal. Ask your company admin or EcoFocus Support to send an invitation first.
            </div>
          ) : null}
          {params.error === "access_paused" ? (
            <div className="px-4 pb-4 text-sm text-rose-600 sm:px-0">
              Portal access for this account is currently paused. Contact your company admin or EcoFocus Support if you need access restored.
            </div>
          ) : null}
          {params.error === "invalid_dev_role" ? (
            <div className="px-4 pb-4 text-sm text-rose-600 sm:px-0">
              Invalid dev bypass role selection.
            </div>
          ) : null}
          {params.password_set === "1" ? (
            <div className="px-4 pb-4 text-sm text-emerald-700 sm:px-0">
              Your password has been saved. Sign in with your work email and password below.
            </div>
          ) : null}
          {params.password_reset === "1" ? (
            <div className="px-4 pb-4 text-sm text-emerald-700 sm:px-0">
              Your password has been reset. Sign in with your work email and new password below.
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
