const { test } = require('node:test');
const assert = require('node:assert/strict');
const { updateHealth, reconcile } = require('../lib/reconcile');

test('inactive bypasses tolerance and persists until a successful probe', () => {
 const state = { healthy: true, failures: 0 };
 updateHealth(state, { ok: false, inactive: true }, 100);
 assert.equal(state.healthy, false);
 updateHealth(state, { ok: false }, 200);
 assert.equal(state.inactive, true);
 updateHealth(state, { ok: true }, 300);
 assert.equal(state.healthy, true);
 assert.equal(state.inactive, false);
});

test('ordinary failures still require three probes', () => {
 const state = { healthy: true, failures: 0 };
 updateHealth(state, { ok: false }, 0);
 updateHealth(state, { ok: false }, 1);
 assert.equal(state.healthy, true);
 updateHealth(state, { ok: false }, 2);
 assert.equal(state.healthy, false);
 assert.equal(state.unhealthySince, 2);
});

test('remove inactive immediately when all down; preserve other records and retry failures', async () => {
 const servers = [{ ip: '192.0.2.1', name: 'inactive' }, { ip: '192.0.2.2', name: 'ordinary' }];
 const states = new Map(servers.map(s => [s.ip, { healthy: false, unhealthySince: 100 }]));
 states.get(servers[0].ip).inactive = true;
 const removed = [];
 let fail = true;
 const dns = {
  list: async () => servers.map(s => ({ id: s.name, content: s.ip })).concat({ id: 'unknown', content: '192.0.2.3' }),
  remove: async id => { if (fail) throw new Error('retry'); removed.push(id); },
 };
 assert.equal(await reconcile(servers, states, dns, 100, () => {}), false);
 fail = false;
 assert.equal(await reconcile(servers, states, dns, 100, () => {}), true);
 assert.deepEqual(removed, ['inactive']);
});

test('failed replacement addition does not prevent inactive removal', async () => {
 const servers = [{ ip: '192.0.2.1', name: 'inactive' }, { ip: '192.0.2.2', name: 'active' }];
 const states = new Map([
  [servers[0].ip, { healthy: false, inactive: true, unhealthySince: 100 }],
  [servers[1].ip, { healthy: true }],
 ]);
 const removed = [];
 const dns = {
  list: async () => [{ id: 'inactive', content: servers[0].ip }],
  add: async () => { throw new Error('addition failed'); },
  remove: async id => removed.push(id),
 };
 assert.equal(await reconcile(servers, states, dns, 100, () => {}), false);
 assert.deepEqual(removed, ['inactive']);
});

test('reports inactive transition even when already unhealthy, only once', () => {
 const state = { healthy: false, failures: 3 };
 assert.equal(updateHealth(state, { ok: false, inactive: true }, 100), true);
 assert.equal(updateHealth(state, { ok: false, inactive: true }, 200), false);
 assert.equal(updateHealth(state, { ok: false }, 300), false);
 assert.equal(updateHealth(state, { ok: true }, 400), true);
});
