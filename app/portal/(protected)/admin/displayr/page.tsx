import { DisplayrTestInvitation } from '@/components/portal/DisplayrTestInvitation';
import { DisplayrMailboxCheck } from '@/components/portal/DisplayrMailboxCheck';
import { DisplayrMailboxConnect } from '@/components/portal/DisplayrMailboxConnect';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { mailboxAdministrator, mailboxStatus } from '@/lib/portal/displayr-mailbox';
import { MAILBOX_EMAIL } from '@/lib/portal/displayr-mailbox-crypto';
import { provisioningEnabled } from '@/lib/portal/displayr-provisioning-store';

export const dynamic = 'force-dynamic';
export default async function DisplayrMailboxPage({ searchParams }: { searchParams: Promise<{ result?: string; reason?: string }> }) {
  if (!(await mailboxAdministrator())) redirect('/portal/home');
  const status = await mailboxStatus();
  const automaticOnboardingConfigured = provisioningEnabled() && process.env.DISPLAYR_GATEWAY_ENABLED === 'true';
  const { result, reason } = await searchParams;
  const messages: Record<string, string> = {
    connected: 'The provisioning mailbox is connected.',
    'wrong-mailbox': `That Google account was not connected. Choose ${MAILBOX_EMAIL} and try again.`,
    cancelled: 'Google authorization was cancelled. You can try again when ready.',
    denied: 'The connection attempt expired or did not match your portal session. Please start again.',
    failed: 'The mailbox could not be connected. Please start again.',
    unavailable: 'Mailbox setup is not ready. Check the server configuration and connection storage.',
  };
  const denialMessages: Record<string, string> = {
    'callback-origin': 'Google returned to an unexpected portal address.',
    'admin-session': 'Your administrator sign-in could not be verified. Sign in to the portal again.',
    'state-missing': 'The return from Google did not include a valid connection reference.',
    'cookie-missing': 'The browser did not return the connection cookie. Start again in the same browser window with cookies enabled.',
    'cookie-mismatch': 'The return from Google belongs to a different connection attempt. Close older Google authorization tabs and start again.',
    'state-storage': 'The portal could not check the saved connection attempt. Contact support.',
    'state-unmatched': 'The saved attempt expired, was already used, or belongs to a different portal login. Start a new connection attempt.',
    'code-missing': 'Google did not return an authorization code. Start again and approve mailbox access.',
  };
  const denialMessage = result === 'denied' && reason && Object.hasOwn(denialMessages, reason) ? denialMessages[reason] : null;
  return <section className="mx-auto max-w-3xl space-y-5 rounded-md border border-slate-200 bg-white p-6">
    <h1 className="text-2xl font-semibold">Displayr provisioning mailbox</h1>
    <p>The provisioning worker uses read-only access to {MAILBOX_EMAIL} to verify Displayr invitations.</p>
    {result && messages[result] ? <p role="status" className="rounded-md bg-slate-100 p-4">{denialMessage || messages[result]}{denialMessage ? ` Reference: ${reason}.` : null}</p> : null}
    <p>{status.connectedAt ? 'A mailbox connection is saved.' : 'No mailbox connection is saved yet.'}</p>
    {!status.configured ? <p>The Google client ID, client secret, and mailbox encryption key must be configured on the portal server.</p> : null}
    {!status.storageReady ? <p>Mailbox connection storage needs to be initialized.</p> : null}
    <DisplayrMailboxConnect disabled={!status.configured || !status.storageReady} connected={Boolean(status.connectedAt)} />
    <DisplayrMailboxCheck disabled={!status.configured || !status.storageReady || !status.connectedAt} />
    <DisplayrTestInvitation disabled={!status.configured || !status.storageReady || !status.connectedAt} />
    <p className="text-sm text-slate-600">
      {automaticOnboardingConfigured ? <>
        Automatic Displayr onboarding is configured for eligible portal users. Check a viewer’s setup in{' '}
        <Link href="/portal/admin/dashboards" className="font-medium text-emerald-800 underline underline-offset-2">Dashboard Access</Link>.
      </> : 'Automatic Displayr onboarding is disabled in this environment.'}
    </p>
  </section>;
}
