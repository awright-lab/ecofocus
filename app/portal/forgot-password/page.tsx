import Link from "next/link";
import { ForgotPasswordForm } from "@/components/portal/ForgotPasswordForm";
import { buildPortalMetadata } from "@/lib/portal/metadata";

export const metadata = buildPortalMetadata(
  "Forgot Password",
  "Request a password reset for your EcoFocus portal account.",
);

export default async function PortalForgotPasswordPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) || {};
  const emailParam = params.email;
  const email = Array.isArray(emailParam) ? emailParam[0] : emailParam || "";

  return (
    <div className="min-h-screen bg-[#f4f8f7] px-4 py-10 sm:px-6">
      <div className="mx-auto grid max-w-6xl gap-8 lg:grid-cols-[1.05fr_0.95fr]">
        <section className="rounded-md bg-[#102d2a] p-8 text-white sm:p-10">
          <p className="text-[11px] font-semibold uppercase tracking-[0.26em] text-emerald-200">Private EcoFocus Portal</p>
          <h1 className="mt-4 max-w-xl text-4xl font-semibold leading-tight">
            Reset your portal password.
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-emerald-50/85">
            Enter the work email tied to your EcoFocus portal account and we’ll send a password reset link.
          </p>
        </section>

        <section className="rounded-md border border-slate-200 bg-white p-6 sm:p-8">
          <div className="mx-auto max-w-xl space-y-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-600">Password recovery</p>
              <h2 className="text-2xl font-semibold text-slate-900">Forgot your password?</h2>
            </div>

            {params.error === "reset_callback_failed" ? (
              <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                The password reset link could not be completed. Request a fresh reset email and open it in the same browser.
              </div>
            ) : null}

            <ForgotPasswordForm initialEmail={email} />

            <Link href="/login" className="text-sm font-semibold text-emerald-700 transition hover:text-emerald-800">
              Back to portal login
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
