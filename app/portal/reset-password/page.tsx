import Link from "next/link";
import { ResetPasswordForm } from "@/components/portal/ResetPasswordForm";
import { ResetPasswordHandler } from "@/components/portal/ResetPasswordHandler";
import { buildPortalMetadata } from "@/lib/portal/metadata";

export const metadata = buildPortalMetadata(
  "Reset Password",
  "Choose a new password for your EcoFocus portal account.",
);

export default async function PortalResetPasswordPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) || {};
  const tokenParam = params.token;
  const token = Array.isArray(tokenParam) ? tokenParam[0] : tokenParam || "";
  const codeParam = params.code;
  const code = Array.isArray(codeParam) ? codeParam[0] : codeParam;
  const tokenHashParam = params.token_hash;
  const tokenHash = Array.isArray(tokenHashParam) ? tokenHashParam[0] : tokenHashParam;
  const typeParam = params.type;
  const type = Array.isArray(typeParam) ? typeParam[0] : typeParam;

  return (
    <div className="min-h-screen bg-[#f4f8f7] px-4 py-10 sm:px-6">
      <div className="mx-auto grid max-w-6xl gap-8 lg:grid-cols-[1.05fr_0.95fr]">
        <section className="rounded-md bg-[#102d2a] p-8 text-white sm:p-10">
          <p className="text-[11px] font-semibold uppercase tracking-[0.26em] text-emerald-200">Private EcoFocus Portal</p>
          <h1 className="mt-4 max-w-xl text-4xl font-semibold leading-tight">
            Choose a new password.
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-emerald-50/85">
            Once your new password is saved, you can return to the portal login page and sign in with your work email and password.
          </p>
        </section>

        <section className="rounded-md border border-slate-200 bg-white p-6 sm:p-8">
          <div className="mx-auto max-w-xl space-y-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-600">Password reset</p>
              <h2 className="text-2xl font-semibold text-slate-900">Set your new password</h2>
            </div>

            {token ? <ResetPasswordForm token={token} /> : <ResetPasswordHandler code={code} tokenHash={tokenHash} type={type} />}

            <Link href="/login" className="text-sm font-semibold text-emerald-700 transition hover:text-emerald-800">
              Back to portal login
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
