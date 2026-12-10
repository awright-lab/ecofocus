'use client';

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getBrowserSupabase, setPortalRememberPreference } from "@/lib/supabase/client";

export default function LoginForm({
  redirect,
  initialEmail = "",
  forgotPasswordHref = redirect.startsWith("/portal") ? "/portal/forgot-password" : "/forgot-password",
  notice,
}: {
  redirect: string;
  initialEmail?: string;
  forgotPasswordHref?: string;
  notice?: ReactNode;
}) {
  const router = useRouter();
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [status, setStatus] = useState<"idle" | "sending" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const fieldClassName = "mt-1.5 w-full rounded border border-slate-400 bg-white px-3 py-2.5 text-base text-slate-950 placeholder:text-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-tealbrand-700 sm:text-sm";

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus("sending");
    setError(null);
    try {
      const supabase = getBrowserSupabase();
      // Use the exact origin the user is on to avoid PKCE domain mismatches (www vs apex).
      const redirectTarget = redirect || "/portal";
      let authError: Error | null = null;
      setPortalRememberPreference(remember);

      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      authError = error;

      if (authError) throw authError;

      router.replace(redirectTarget);
      router.refresh();
      return;
    } catch (err: any) {
      const rawMessage = err?.message || "Sign-in failed";
      const message =
        rawMessage === "Failed to fetch"
          ? "Unable to reach the authentication service. Check the deployed Supabase URL/DNS configuration."
          : rawMessage.includes("Invalid login credentials")
            ? "That username or password did not match our records."
            : rawMessage;
      setError(message);
      setStatus("error");
    }
  };

  return (
    <div className="mx-auto w-full max-w-md space-y-6 px-5 py-8 sm:px-8">
      <div>
        <h1 id="sign-in-heading" className="text-3xl font-semibold tracking-tight text-slate-950">Sign in</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Access your EcoFocus workspace with your work email.
        </p>
      </div>

      {notice}

      <form onSubmit={onSubmit} className="space-y-5">
        <div>
          <label className="block text-sm font-medium text-slate-800" htmlFor="email">
            Work email
          </label>
          <input
            id="email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={fieldClassName}
            autoComplete="email"
            placeholder="you@company.com"
          />
        </div>

        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <label className="text-sm font-medium text-slate-800" htmlFor="password">
              Password
            </label>
            <Link href={forgotPasswordHref} className="rounded-sm text-sm font-semibold text-emerald-800 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700">
              Forgot password?
            </Link>
          </div>
          <input
            id="password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={fieldClassName}
            autoComplete="current-password"
          />
        </div>

        <label className="flex items-start gap-3 text-sm text-slate-800">
          <input
            type="checkbox"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
            className="mt-0.5 h-4 w-4 rounded-sm accent-emerald-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700"
          />
          <span>
            <span className="block font-medium">Remember this browser</span>
            <span className="mt-0.5 block text-xs text-slate-600">Keep me signed in for up to 30 days.</span>
          </span>
        </label>

        <button
          type="submit"
          disabled={!email || status === "sending" || !password}
          className="flex min-h-11 w-full items-center justify-center rounded bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700 disabled:cursor-not-allowed disabled:bg-emerald-800/80"
        >
          {status === "sending" ? "Signing in…" : "Sign in"}
        </button>

        {error ? <p role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-800">{error}</p> : null}
      </form>
    </div>
  );
}
