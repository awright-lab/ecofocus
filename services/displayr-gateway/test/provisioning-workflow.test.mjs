import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceProvisioning } from '../provisioning-workflow.mjs';
function fixture(stage='queued') {
 const job={userId:'u',leaseId:'lease',stage,createdAt:'2026-09-29T00:00:00Z'};
 const saved={email:'viewer@example.org',password:'never-log-this'};
 const events=[]; const reads=[]; const permits=new Set();
 const f={job,events,reads,allowed:true,lease:true,login:true,account:'absent',invitation:'verified',synced:true};
 f.effects={
  store:{ensureCredentials:async()=>{events.push('save-credentials');return saved;},credentials:async()=>saved,
   transition:async(_,next)=>{if(!f.lease)return false;events.push(next.stage);Object.assign(job,next);return true;},
   consumePermit:async(_,operation)=>{
    if(!f.lease||permits.has(operation))return false;
    permits.add(operation);
    if(operation==='invite')job.invitationAttempted=true;
    if(operation==='invite_retry')job.invitationRetryRequested=false;
    events.push('permit-'+operation);
    return true;
   }},
  eligible:async()=>f.allowed,
  inspectAccount:async()=>{reads.push('directory');return {status:f.account};},
  invite:async(_credential,authorizeSubmit)=>{
   if(!(await authorizeSubmit()))throw Error('invitation submission refused');
   events.push('invite');
  },
  findInvitation:async()=>{reads.push('mailbox');return {status:f.invitation,link:'private-activation-url'};},
  activate:async()=>{events.push('activate');},
  verifyLogin:async()=>f.login,
  synchronize:async()=>{events.push('sync-current-assignments');return {verified:f.synced};},
 };
 return f;
}
test('persists credentials before invitation and verifies activation and permissions before ready',async()=>{
 const f=fixture();
 assert.equal((await advanceProvisioning(f.job,f.effects)).status,'waiting');
 assert.deepEqual(f.events,['save-credentials','invitation_pending','permit-invite','invite']);
 assert.deepEqual(await advanceProvisioning(f.job,f.effects),{status:'ready'});
 assert.equal(f.events.filter(x=>x==='invite').length,1);
 assert(f.events.indexOf('activate')<f.events.indexOf('sync-current-assignments'));
 assert.equal(f.events.at(-1),'ready');
});
test('lost creation response never causes another invitation on retry',async()=>{
 const f=fixture();
 const submit=f.effects.invite;
 f.effects.invite=async(credential,authorizeSubmit)=>{
  await submit(credential,authorizeSubmit);
  throw Error('private data');
 };
 assert.deepEqual(await advanceProvisioning(f.job,f.effects),{status:'waiting',reason:'invitation_outcome_unknown'});
 assert.equal(f.job.invitationAttempted,true);
 f.invitation='none';await advanceProvisioning(f.job,f.effects);
 assert.equal(f.events.filter(x=>x==='invite').length,1);
 assert.deepEqual(f.reads,['directory','mailbox']);
 assert.equal(f.job.stage,'invitation_pending');
});
test('an invitation preflight failure leaves the job queued and can retry without spending a permit',async()=>{
 const f=fixture();
 const submit=f.effects.invite;
 let secondDecision;
 f.effects.invite=async()=>{throw Error('form failed before submission');};
 assert.deepEqual(await advanceProvisioning(f.job,f.effects),{status:'waiting',reason:'invitation_preflight_failed'});
 assert.equal(f.job.stage,'queued');
 assert.deepEqual(f.events,['save-credentials']);
 f.effects.invite=async(credential,authorizeSubmit)=>{
  await submit(credential,authorizeSubmit);
  secondDecision=await authorizeSubmit();
 };
 assert.equal((await advanceProvisioning(f.job,f.effects)).status,'waiting');
 assert.equal(secondDecision,false);
 assert.deepEqual(f.events,['save-credentials','save-credentials','invitation_pending','permit-invite','invite']);
});
test('pending jobs can recover an explicitly unused invitation permit after mailbox and directory checks',async()=>{
 const unused=fixture('invitation_pending');
 unused.job.invitationAttempted=false;
 unused.invitation='none';
 assert.equal((await advanceProvisioning(unused.job,unused.effects)).status,'waiting');
 assert.deepEqual(unused.reads,['mailbox','directory']);
 assert.deepEqual(unused.events,['permit-invite','invite']);

 const alreadyInvited=fixture('invitation_pending');
 alreadyInvited.job.invitationAttempted=false;
 alreadyInvited.invitation='none';
 alreadyInvited.account='invited';
 assert.equal((await advanceProvisioning(alreadyInvited.job,alreadyInvited.effects)).status,'waiting');
 assert.deepEqual(alreadyInvited.reads,['mailbox','directory']);
 assert.deepEqual(alreadyInvited.events,[]);

 const unknown=fixture('invitation_pending');
 unknown.invitation='none';
 assert.equal((await advanceProvisioning(unknown.job,unknown.effects)).status,'waiting');
 assert.deepEqual(unknown.reads,['mailbox']);
 assert.deepEqual(unknown.events,[]);
});
test('an explicit retry consumes its own permit at submission after checking mailbox and directory', async () => {
 const f = fixture('invitation_pending');
 f.job.invitationAttempted = true;
 f.job.invitationRetryRequested = true;
 f.invitation = 'none';
 const submit = f.effects.invite;
 f.effects.invite = async () => { throw Error('form failed before submission'); };

 assert.deepEqual(await advanceProvisioning(f.job, f.effects), {
  status: 'waiting',
  reason: 'invitation_preflight_failed',
 });
 assert.deepEqual(f.reads, ['mailbox', 'directory']);
 assert.deepEqual(f.events, []);
 assert.equal(f.job.invitationRetryRequested, true);

 f.reads.length = 0;
 f.effects.invite = submit;
 assert.equal((await advanceProvisioning(f.job, f.effects)).status, 'waiting');
 assert.deepEqual(f.reads, ['mailbox', 'directory']);
 assert.deepEqual(f.events, ['permit-invite_retry', 'invite']);
 assert.equal(f.job.invitationRetryRequested, false);

 f.reads.length = 0;
 assert.equal((await advanceProvisioning(f.job, f.effects)).status, 'waiting');
 assert.deepEqual(f.reads, ['mailbox']);
 assert.deepEqual(f.events, ['permit-invite_retry', 'invite']);
});
test('an explicit retry does not submit if the directory cannot confirm the account is absent', async () => {
 for (const account of ['active', 'invited', 'ambiguous']) {
  const f = fixture('invitation_pending');
  f.job.invitationAttempted = true;
  f.job.invitationRetryRequested = true;
  f.account = account;
  f.invitation = 'none';

  await advanceProvisioning(f.job, f.effects);
  assert.deepEqual(f.reads, ['mailbox', 'directory']);
  assert(f.events.every((event) => !event.startsWith('permit-') && event !== 'invite'));
 }
});
test('an explicit retry never sends if an invitation is found or unverified in the mailbox', async () => {
 const matched = fixture('invitation_pending');
 matched.job.invitationAttempted = true;
 matched.job.invitationRetryRequested = true;
 assert.deepEqual(await advanceProvisioning(matched.job, matched.effects), { status: 'ready' });
 assert.deepEqual(matched.reads, ['mailbox']);
 assert.deepEqual(matched.events, [
  'activation_pending', 'permit-activate', 'activate', 'credentials_verified', 'sync-current-assignments', 'ready',
 ]);

 const unverified = fixture('invitation_pending');
 unverified.job.invitationAttempted = true;
 unverified.job.invitationRetryRequested = true;
 unverified.invitation = 'ambiguous';
 assert.equal((await advanceProvisioning(unverified.job, unverified.effects)).reason, 'invitation_not_verified');
 assert.deepEqual(unverified.reads, ['mailbox']);
 assert.deepEqual(unverified.events, ['needs_attention']);
});
test('uncertain activation is resolved by login, never repeated',async()=>{
 const f=fixture('invitation_pending');
 f.effects.activate=async()=>{f.events.push('activate');throw Error('private data');};
 assert.equal((await advanceProvisioning(f.job,f.effects)).status,'ready');
 assert.equal(f.events.filter(x=>x==='activate').length,1);
 const restart=fixture('activation_pending');restart.login=false;
 const result=await advanceProvisioning(restart.job,restart.effects);
 assert.equal(result.reason,'activation_requires_review');
 assert(!restart.events.includes('activate'));
 assert(!JSON.stringify(result).includes('private'));
});
test('untrusted invitations, stale leases, disabled users, and mismatched existing credentials never write upstream',async()=>{
 const untrusted=fixture('invitation_pending');untrusted.invitation='ambiguous';
 assert.equal((await advanceProvisioning(untrusted.job,untrusted.effects)).reason,'invitation_not_verified');
 assert(!untrusted.events.includes('activate'));
 const stale=fixture();stale.lease=false;
 assert.equal((await advanceProvisioning(stale.job,stale.effects)).reason,'invitation_preflight_failed');
 assert.equal(stale.job.stage,'queued');
 assert.deepEqual(stale.events,['save-credentials']);
 const disabled=fixture();disabled.allowed=false;
 assert.equal((await advanceProvisioning(disabled.job,disabled.effects)).status,'paused');assert.deepEqual(disabled.events,[]);
 const existing=fixture();existing.account='active';existing.login=false;
 assert.equal((await advanceProvisioning(existing.job,existing.effects)).reason,'existing_account_credentials');assert(!existing.events.includes('invite'));
});
test('pending permission readback never becomes ready',async()=>{
 const f=fixture('credentials_verified');f.synced=false;
 assert.equal((await advanceProvisioning(f.job,f.effects)).reason,'permissions_pending');
 assert.equal(f.job.stage,'credentials_verified');
});
