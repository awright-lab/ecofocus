import { createAuthFetch } from './auth-fetch';
import { createBrowserClient, type CookieOptions } from '@supabase/ssr';
import { PORTAL_REMEMBER_COOKIE, PORTAL_REMEMBER_MAX_AGE, getPortalCookieDomain } from '@/lib/portal/session';

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';

function readCookies() {
  if (typeof document === 'undefined') return [];
  return document.cookie.split(/;\s*/).flatMap((entry) => {
    const separator = entry.indexOf('=');
    if (separator < 1) return [];
    const name = entry.slice(0, separator);
    const rawValue = entry.slice(separator + 1);
    try {
      return [{ name, value: decodeURIComponent(rawValue) }];
    } catch {
      return [{ name, value: rawValue }];
    }
  });
}

function writeCookie(name: string, value: string, options: CookieOptions = {}) {
  if (typeof document === 'undefined') return;
  const encoded = encodeURIComponent(value);
  const parts = [`${name}=${encoded}`];

  parts.push(`Path=${options.path ?? '/'}`);
  if (options.domain) parts.push(`Domain=${options.domain}`);
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`);
  if (options.sameSite) parts.push(`SameSite=${options.sameSite}`);
  if (options.secure) parts.push('Secure');

  document.cookie = parts.join('; ');
}

function removeCookie(name: string, options: CookieOptions = {}) {
  writeCookie(name, '', { ...options, maxAge: 0, expires: new Date(0) });
}

export function getBrowserSupabase() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error('Missing Supabase client env vars (NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY).');
  }
  const domain = typeof window !== 'undefined' ? getPortalCookieDomain(window.location.host) : undefined;
  let storage: Storage | undefined;
  try { if (typeof window !== 'undefined') storage = window.localStorage; } catch { /* Private browser storage may be unavailable. */ }
  return createBrowserClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { fetch: createAuthFetch({ origin: new URL(SUPABASE_URL).origin, storage }) },
    cookies: {
      getAll: readCookies,
      setAll(cookiesToSet) {
        const remember = readCookies().find(({ name }) => name === PORTAL_REMEMBER_COOKIE)?.value === '1';
        for (const { name, value, options } of cookiesToSet) {
          if (domain) {
            // Older server refreshes could leave a same-name host-only cookie.
            removeCookie(name, { ...options, domain: undefined });
          }
          const scopedOptions = { ...options, domain: options.domain ?? domain };
          if (value) {
            writeCookie(name, value, {
              ...scopedOptions,
              maxAge: options.maxAge ?? (remember ? PORTAL_REMEMBER_MAX_AGE : undefined),
            });
          } else {
            removeCookie(name, scopedOptions);
          }
        }
      },
    },
  });
}

export function setPortalRememberPreference(remember: boolean) {
  if (remember) {
    writeCookie(PORTAL_REMEMBER_COOKIE, '1', {
      path: '/',
      maxAge: PORTAL_REMEMBER_MAX_AGE,
      sameSite: 'lax',
      secure: typeof window !== 'undefined' ? window.location.protocol === 'https:' : true,
      domain: typeof window !== 'undefined' ? getPortalCookieDomain(window.location.host) : undefined,
    });
    return;
  }

  removeCookie(PORTAL_REMEMBER_COOKIE, {
    path: '/',
    domain: typeof window !== 'undefined' ? getPortalCookieDomain(window.location.host) : undefined,
  });
}
