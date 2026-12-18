import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionBroker } from '../session-broker.mjs';

test('concurrent requests share authentication but get independent cookie copies', async () => {
  let calls = 0;
  const broker = createSessionBroker({ authenticate: async id => { calls++; return [{ name: 'viewer', value: id }]; } });
  const [a, b] = await Promise.all([broker.getCookies('alice'), broker.getCookies('alice')]);
  a[0].value = 'changed';
  assert.equal(b[0].value, 'alice');
  assert.equal((await broker.getCookies('alice'))[0].value, 'alice');
  assert.equal(calls, 1);
  assert.equal((await broker.getCookies('bob'))[0].value, 'bob');
  assert.equal(calls, 2);
});

test('cache expiry and invalidation require fresh authentication', async () => {
  let time = 0, calls = 0;
  const broker = createSessionBroker({ now: () => time, ttlMs: 10, authenticate: async () => [{ name: 'viewer', value: String(++calls) }] });
  assert.equal((await broker.getCookies('alice'))[0].value, '1');
  time = 10;
  assert.equal((await broker.getCookies('alice'))[0].value, '2');
  broker.invalidate('alice');
  assert.equal((await broker.getCookies('alice'))[0].value, '3');
});

test('synchronous sign-in errors are redacted, cooled down and retried later', async () => {
  let time = 0, calls = 0;
  const broker = createSessionBroker({ now: () => time, cooldownMs: 10, authenticate: () => { calls++; throw new Error('private upstream detail'); } });
  await assert.rejects(broker.getCookies('alice'), { message: 'Viewer authentication unavailable' });
  await assert.rejects(broker.getCookies('alice'), { message: 'Viewer authentication temporarily unavailable' });
  assert.equal(calls, 1);
  time = 11;
  await assert.rejects(broker.getCookies('alice'), { message: 'Viewer authentication unavailable' });
  assert.equal(calls, 2);
});

test('invalidation during sign-in cannot repopulate the cookie cache', async () => {
  let complete;
  const broker = createSessionBroker({ authenticate: () => new Promise(resolve => { complete = resolve; }) });
  const pending = broker.getCookies('alice');
  await Promise.resolve();
  broker.invalidate('alice');
  complete([{ name: 'viewer', value: 'alice' }]);
  await assert.rejects(pending, { message: 'Viewer authentication unavailable' });
});

test('discarding a rejected viewer session refreshes only its generation and coalesces fresh lookups', async () => {
  const calls = new Map();
  const broker = createSessionBroker({ authenticate: async (id) => {
    const count = (calls.get(id) || 0) + 1;
    calls.set(id, count);
    return [{ name: 'viewer', value: `${id}-${count}` }];
  } });
  const [alice, aliceAgain, bob] = await Promise.all([
    broker.getSession('alice'), broker.getSession('alice'), broker.getSession('bob'),
  ]);
  assert.equal(typeof alice.sessionKey, 'symbol');
  assert.equal(aliceAgain.sessionKey, alice.sessionKey);
  assert.notEqual(bob.sessionKey, alice.sessionKey);
  alice.cookies[0].value = 'changed';
  assert.equal(aliceAgain.cookies[0].value, 'alice-1');
  assert.equal((await broker.getCookies('alice'))[0].value, 'alice-1');

  assert.equal(broker.discardSession('bob', alice.sessionKey), false);
  assert.equal(broker.discardSession('alice', alice.sessionKey), true);
  assert.equal(broker.discardSession('alice', alice.sessionKey), false);
  const [fresh, freshAgain] = await Promise.all([broker.getSession('alice'), broker.getSession('alice')]);
  assert.notEqual(fresh.sessionKey, alice.sessionKey);
  assert.equal(freshAgain.sessionKey, fresh.sessionKey);
  assert.equal(freshAgain.cookies[0].value, 'alice-2');

  assert.equal(broker.discardSession('alice', alice.sessionKey), false);
  assert.equal((await broker.getSession('alice')).sessionKey, fresh.sessionKey);
  assert.equal((await broker.getSession('bob')).sessionKey, bob.sessionKey);
  assert.deepEqual(Object.fromEntries(calls), { alice: 2, bob: 1 });
});

test('rejecting an expired generation leaves an in-flight sign-in intact', async () => {
  let time = 0, calls = 0;
  const started = Promise.withResolvers();
  const complete = Promise.withResolvers();
  const broker = createSessionBroker({ now: () => time, ttlMs: 10, authenticate: () => {
    if (++calls === 1) return [{ name: 'viewer', value: 'old' }];
    started.resolve();
    return complete.promise;
  } });
  const old = await broker.getSession('alice');
  time = 10;
  const pending = broker.getSession('alice');
  await started.promise;

  broker.discardSession('alice', old.sessionKey);
  const joined = broker.getSession('alice');
  complete.resolve([{ name: 'viewer', value: 'fresh' }]);
  const [fresh, freshAgain] = await Promise.all([pending, joined]);
  assert.notEqual(fresh.sessionKey, old.sessionKey);
  assert.equal(freshAgain.sessionKey, fresh.sessionKey);
  assert.equal(freshAgain.cookies[0].value, 'fresh');
  assert.equal(calls, 2);
});

test('discarding a previous session does not reset the sign-in failure cooldown', async () => {
  let time = 0, calls = 0;
  const broker = createSessionBroker({ now: () => time, ttlMs: 10, cooldownMs: 10, authenticate: () => {
    if (++calls === 2) throw new Error('private upstream detail');
    return [{ name: 'viewer', value: String(calls) }];
  } });
  const old = await broker.getSession('alice');
  time = 10;
  await assert.rejects(broker.getSession('alice'), { message: 'Viewer authentication unavailable' });
  broker.discardSession('alice', old.sessionKey);

  await assert.rejects(broker.getSession('alice'), { message: 'Viewer authentication temporarily unavailable' });
  assert.equal(calls, 2);
  time = 20;
  const fresh = await broker.getSession('alice');
  assert.notEqual(fresh.sessionKey, old.sessionKey);
  assert.equal(fresh.cookies[0].value, '3');
});
