import Image from "next/image";
import LoginForm from "@/app/login/LoginForm";
import { buildPortalMetadata } from "@/lib/portal/metadata";

export const metadata = buildPortalMetadata(
  "Portal Login",
  "Secure sign-in entry for the private EcoFocus support and data portal.",
);

const signInErrors = new Map([
  ["auth_callback_failed", "Sign-in failed. Please try again or reset your password if the issue persists."],
  ["not_provisioned", "This email address is not yet set up for the EcoFocus portal. Ask your company admin or EcoFocus Support to send an invitation first."],
  ["access_paused", "Portal access for this account is currently paused. Contact your company admin or EcoFocus Support if you need access restored."],
  ["invalid_dev_role", "Invalid dev bypass role selection."],
]);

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
  const signInError = typeof params.error === "string" ? signInErrors.get(params.error) : undefined;
  const signInNotices = [
    invite === "1" && "Your company has prepared portal access for this email. Sign in with the same work email to activate your account.",
    params.password_set === "1" && "Your password has been saved. Sign in with your work email and password below.",
    params.password_reset === "1" && "Your password has been reset. Sign in with your work email and new password below.",
  ].filter((message): message is string => Boolean(message));

  const wordmark = (
    <Image
      src="/images/ef-logo-3.png"
      alt="EcoFocus"
      width={1172}
      height={264}
      sizes="144px"
      className="h-auto w-36"
      priority
    />
  );

  return (
    <main className="min-h-screen bg-[#f8faf9] lg:grid lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <aside aria-label="About the EcoFocus client portal" className="relative isolate hidden overflow-hidden bg-[#102d2a] text-white lg:flex lg:flex-col">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 [background-image:linear-gradient(to_right,rgba(153,246,228,0.16)_1px,transparent_1px),linear-gradient(to_bottom,rgba(153,246,228,0.16)_1px,transparent_1px)] [background-size:36px_36px] [mask-image:radial-gradient(ellipse_at_bottom_right,black,transparent_72%)]"
        />
        <div className="px-12 pt-12 xl:px-16">{wordmark}</div>
        <div className="flex flex-1 flex-col justify-center px-12 pb-20 pt-12 xl:px-16">
          <p className="text-sm font-medium text-teal-200">EcoFocus client portal</p>
          <p className="mt-4 max-w-md text-5xl font-semibold leading-[1.08] tracking-tight xl:text-6xl">Sustainability insights</p>
          <p className="mt-5 max-w-sm text-base leading-relaxed text-emerald-50/80">
            Explore your research dashboards and get support for your EcoFocus workspace.
          </p>
        </div>
      </aside>

      <section aria-labelledby="sign-in-heading" className="lg:flex lg:items-center lg:justify-center lg:py-8">
        <div className="mx-auto w-full max-w-md">
          <div className="px-5 pt-8 sm:px-8 lg:hidden">{wordmark}</div>
          <LoginForm
            redirect={redirect}
            initialEmail={email}
            forgotPasswordHref="/portal/forgot-password"
            notice={signInNotices.length || signInError ? (
              <div className="space-y-2">
                {signInNotices.map((message) => (
                  <p key={message} role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-950">
                    {message}
                  </p>
                ))}
                {signInError ? (
                  <p role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-800">
                    {signInError}
                  </p>
                ) : null}
              </div>
            ) : null}
          />
        </div>
      </section>
    </main>
  );
}
