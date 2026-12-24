// Offline test suite: a mock CoopAgentBridge (plain net server speaking the
// newline-JSON protocol) plus assertions over the TCP client and the structural diff.
//
// Nothing here needs Starsector running. Run with: npm test

import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

import {
  BridgeClient,
  BridgeError,
  BridgeOutcomeUnknownError,
  BridgeTimeoutError,
  BridgeUnreachableError,
  READ_ONLY_COMMANDS
} from '../lib/bridge-client.js';
import { DEFAULT_IGNORE_KEYS, diffEncounters, diffJson, diffLights, diffStorms, leafCount, pickKeyField } from '../lib/diff.js';
import { validateStormArgs } from '../lib/storms.js';
import {
  ACTION_VERBS,
  Bridges,
  NON_VERBS,
  QUERY_VERBS,
  ssAct,
  ssAlignClocks,
  ssAdvanceDays,
  ssDiff,
  ssDump,
  MS_PER_GAME_DAY
} from '../lib/tools.js';

// --------------------------------------------------------------------------
// Mock bridge
// --------------------------------------------------------------------------

/**
 * Speaks the bridge protocol over TCP. `handle(request)` returns one of:
 *   {ok: true, data}        normal answer
 *   {ok: false, error}      the mod's error response
 *   {drop: true}            destroy the socket without answering (mid-request drop)
 *   {silent: true}          read the request, never answer (timeout path)
 * Add `delayMs` to any answer to make responses arrive out of request order.
 */
class MockBridge {
  constructor(handle) {
    this.handle = handle;
    this.connections = 0;
    this.requests = [];
    this.port = 0;
    this._sockets = new Set();
    this._server = net.createServer((socket) => this._onConnection(socket));
  }

  async start() {
    await new Promise((resolve) => this._server.listen(0, '127.0.0.1', resolve));
    this.port = this._server.address().port;
    return this.port;
  }

  async stop() {
    for (const socket of this._sockets) socket.destroy();
    this._sockets.clear();
    await new Promise((resolve) => this._server.close(resolve));
  }

  _onConnection(socket) {
    this.connections++;
    this._sockets.add(socket);
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    socket.on('close', () => this._sockets.delete(socket));

    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        const request = JSON.parse(line);
        this.requests.push(request);
        this._answer(socket, request);
      }
    });
  }

  _answer(socket, request) {
    const reply = this.handle(request);
    if (reply.silent) return;
    if (reply.drop) {
      socket.destroy();
      return;
    }
    const write = () => {
      if (socket.destroyed) return;
      socket.write(`${JSON.stringify({ id: request.id, ...reply })}\n`);
    };
    if (reply.delayMs) setTimeout(write, reply.delayMs);
    else write();
  }
}

function clientFor(bridge, overrides = {}) {
  return new BridgeClient({
    instance: 'host',
    host: '127.0.0.1',
    port: bridge.port,
    timeoutMs: 2000,
    hint: 'Relaunch with -Bridge.',
    ...overrides
  });
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// --------------------------------------------------------------------------
// TCP client
// --------------------------------------------------------------------------

test('correlates responses by id when the bridge answers out of order', async (t) => {
  const bridge = new MockBridge((request) =>
    request.cmd === 'barpool'
      ? { ok: true, data: { verb: 'barpool' }, delayMs: 150 }
      : { ok: true, data: { verb: request.cmd } }
  );
  await bridge.start();
  const client = clientFor(bridge);
  t.after(async () => {
    client.close();
    await bridge.stop();
  });

  const slow = client.send('barpool');
  const fast = client.send('status');

  assert.deepEqual(await fast, { verb: 'status' });
  assert.deepEqual(await slow, { verb: 'barpool' });

  const ids = bridge.requests.map((r) => r.id);
  assert.equal(new Set(ids).size, 2, 'each request carries a distinct id');
});

test('sends args verbatim inside the request envelope', async (t) => {
  const bridge = new MockBridge(() => ({ ok: true, data: {} }));
  await bridge.start();
  const client = clientFor(bridge);
  t.after(async () => {
    client.close();
    await bridge.stop();
  });

  await client.send('market', { marketId: 'jangala' });
  assert.deepEqual(bridge.requests[0], { id: 1, cmd: 'market', args: { marketId: 'jangala' } });

  await client.send('barpool');
  assert.deepEqual(bridge.requests[1].args, {}, 'a verb with no args still sends an empty object');
});

test('times out a request the bridge never answers', async (t) => {
  const bridge = new MockBridge(() => ({ silent: true }));
  await bridge.start();
  const client = clientFor(bridge, { timeoutMs: 200 });
  t.after(async () => {
    client.close();
    await bridge.stop();
  });

  await assert.rejects(() => client.send('fleets'), (err) => {
    assert.ok(err instanceof BridgeTimeoutError);
    assert.match(err.message, /bridge "host" did not answer fleets within 200 ms/);
    return true;
  });
});

test('reconnects and retries once when the socket drops mid-request on a read command', async (t) => {
  let seen = 0;
  const bridge = new MockBridge(() => {
    seen++;
    return seen === 1 ? { drop: true } : { ok: true, data: { attempt: seen } };
  });
  await bridge.start();
  const client = clientFor(bridge);
  t.after(async () => {
    client.close();
    await bridge.stop();
  });

  assert.deepEqual(await client.send('status'), { attempt: 2 });
  assert.equal(bridge.connections, 2, 'the retry opened a fresh connection');
});

test('does not retry a mutating command after a mid-request drop; throws BridgeOutcomeUnknownError', async (t) => {
  let seen = 0;
  const bridge = new MockBridge(() => {
    seen++;
    return seen === 1 ? { drop: true } : { ok: true, data: { attempt: seen } };
  });
  await bridge.start();
  const client = clientFor(bridge);
  t.after(async () => {
    client.close();
    await bridge.stop();
  });

  await assert.rejects(() => client.send('give', { credits: 1000 }), (err) => {
    assert.ok(err instanceof BridgeOutcomeUnknownError);
    assert.equal(err.instance, 'host');
    assert.equal(err.cmd, 'give');
    assert.match(err.message, /may or may not have executed/);
    assert.match(err.message, /status|cargo/);
    return true;
  });

  assert.equal(bridge.requests.length, 1, 'the mutation was sent exactly once, no replayed request line');
  assert.equal(bridge.requests[0].cmd, 'give');
});

test('READ_ONLY_COMMANDS is exactly the read verbs and none of the mutations', () => {
  assert.deepEqual(
    [...READ_ONLY_COMMANDS].sort(),
    [
      'barpool', 'cargo', 'colonizable', 'encounters', 'entities', 'feed', 'fleets', 'ghosts', 'hirable', 'intel',
      'landmarks', 'lights', 'market', 'markets', 'screen', 'status', 'storms', 'streams', 'survey', 'visibility', 'wrecks'
    ]
  );
  // save and mark are actions even though neither changes the campaign: save writes a file and
  // fires the checkpoint, mark writes a log line, and neither is safe to replay on a dropped socket.
  // memory is one verb that both reads and writes, and the retry allowlist is keyed by verb name
  // alone, so it is classed by its worst case.
  for (const mutation of [
    'teleport', 'pause', 'ability', 'setcr', 'give', 'addship', 'objective', 'surveyset',
    'expedition', 'rep', 'netfault', 'save', 'mark', 'memory', 'streamadd', 'streamdespawn',
    'wreckspawn', 'wreckconsume', 'encounterspawn', 'lightspawn', 'lightgrantfault', 'lightmessagehold', 'ghostspawn', 'course'
  ]) {
    assert.ok(!READ_ONLY_COMMANDS.has(mutation), `${mutation} must not be in the read-only allowlist`);
  }
});

test('the read-only allowlist and the ss_dump verb table are the same set', () => {
  assert.deepEqual([...READ_ONLY_COMMANDS].sort(), [...QUERY_VERBS].sort(),
    'a verb ss_dump accepts but the client will not retry, or vice versa, is a wiring slip');
});

test('dropped ambient queries retry once, while triggers and clock alignment are not replayed', async (t) => {
  const calls = new Map();
  const bridge = new MockBridge((request) => {
    const count = (calls.get(request.cmd) ?? 0) + 1;
    calls.set(request.cmd, count);
    return count === 1 ? { drop: true } : { ok: true, data: { campaignTimestamp: 123, count: 0, streams: {} } };
  });
  await bridge.start();
  const client = clientFor(bridge);
  t.after(async () => {
    client.close();
    await bridge.stop();
  });

  assert.equal((await client.send('streams')).campaignTimestamp, 123);
  assert.equal(calls.get('streams'), 2);
  assert.equal((await client.send('wrecks')).campaignTimestamp, 123);
  assert.equal(calls.get('wrecks'), 2);
  assert.equal((await client.send('encounters')).campaignTimestamp, 123);
  assert.equal(calls.get('encounters'), 2);
  assert.equal((await client.send('lights')).campaignTimestamp, 123);
  assert.equal(calls.get('lights'), 2);
  assert.equal((await client.send('storms')).campaignTimestamp, 123);
  assert.equal(calls.get('storms'), 2);
  assert.equal((await client.send('ghosts')).campaignTimestamp, 123);
  assert.equal(calls.get('ghosts'), 2);
  for (const cmd of ['streamadd', 'streamdespawn', 'clockalign', 'wreckspawn', 'wreckconsume', 'encounterspawn', 'lightspawn', 'lightgrantfault', 'lightmessagehold', 'ghostspawn', 'course']) {
    await assert.rejects(() => client.send(cmd), BridgeOutcomeUnknownError);
    assert.equal(calls.get(cmd), 1, `${cmd} must not be replayed after a lost response`);
  }
});

test('native course setup and clearing stay action-only and preserve arguments', async (t) => {
  const hostBridge = new MockBridge(request => ({ ok:true, data:{ nativeCourse:true, args:request.args } }));
  const guestBridge = new MockBridge(() => ({ ok:false, error:'IllegalStateException: Course setup requires paused campaign' }));
  await hostBridge.start(); await guestBridge.start();
  const bridges=bridgesFor(hostBridge.port,guestBridge.port);
  t.after(async()=>{bridges.closeAll();await hostBridge.stop();await guestBridge.stop();});
  for(const args of [{x:125,y:-35},{clear:true}])
    assert.deepEqual(await ssAct(bridges,'host','course',args),{nativeCourse:true,args});
  await assert.rejects(()=>ssAct(bridges,'guest','course',{x:0,y:0}),/paused campaign/);
  await assert.rejects(()=>ssDump(bridges,'host','course'),/unknown query verb/);
});

test('ghost diagnostics and native setup preserve results and role refusals', async (t) => {
  const table = { cacheType: 'coop.campaign.CoopSensorGhostManager', ownedCachedHandle: true,
    managers: [], trails: [{ id: 'trail-a', segments: [{ identity: 'local-7', discovered: true }] }] };
  const hostBridge = new MockBridge((request) => request.cmd === 'ghosts'
    ? { ok: true, data: table }
    : request.args.kind === 'leviathan'
      ? { ok: true, data: { created: 1, kind: request.args.kind } }
      : { ok: false, error: 'IllegalStateException: Cosmetic setup requires Guest' });
  const guestBridge = new MockBridge((request) => request.cmd === 'ghosts'
    ? { ok: true, data: table }
    : request.args.kind === 'charger'
      ? { ok: true, data: { created: 0, refusedByNativeCreator: true } }
      : { ok: false, error: 'IllegalStateException: Trail setup requires Host' });
  await hostBridge.start(); await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => { bridges.closeAll(); await hostBridge.stop(); await guestBridge.stop(); });
  assert.deepEqual(await ssDump(bridges, 'guest', 'ghosts'), table);
  assert.deepEqual(await ssAct(bridges, 'host', 'ghostspawn', { kind: 'leviathan' }), { created: 1, kind: 'leviathan' });
  assert.deepEqual(await ssAct(bridges, 'guest', 'ghostspawn', { kind: 'charger' }), { created: 0, refusedByNativeCreator: true });
  await assert.rejects(() => ssAct(bridges, 'guest', 'ghostspawn', { kind: 'calf' }), /Trail setup requires Host/);
  await assert.rejects(() => ssAct(bridges, 'host', 'ghostspawn', { kind: 'charger' }), /Cosmetic setup requires Guest/);
  await assert.rejects(() => ssDump(bridges, 'host', 'ghostspawn'), /unknown query verb/);
  await assert.rejects(() => ssAct(bridges, 'host', 'ghosts'), /unknown action verb/);
});

test('encounter query and native QA creation preserve arguments and guest refusal', async (t) => {
  const table = { campaignTimestamp: 123, truncated: false, encounters: {} };
  const hostBridge = new MockBridge((request) => request.cmd === 'encounters'
    ? { ok: true, data: table } : { ok: true, data: { created: true, createdCount: 1, args: request.args } });
  const guestBridge = new MockBridge((request) => request.cmd === 'encounters'
    ? { ok: true, data: table } : { ok: false, error: 'IllegalStateException: encounterspawn is host-only' });
  await hostBridge.start(); await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => { bridges.closeAll(); await hostBridge.stop(); await guestBridge.stop(); });
  const args = { creator: 'dire', x: -61234.5, y: 25000, depth: 3, threatRollRan: false, seed: '-9223372036854775808' };
  assert.deepEqual(await ssDump(bridges, 'guest', 'encounters'), table);
  assert.deepEqual(await ssAct(bridges, 'host', 'encounterspawn', args), { created: true, createdCount: 1, args });
  await assert.rejects(() => ssAct(bridges, 'guest', 'encounterspawn', args), /host-only/);
  await assert.rejects(() => ssDump(bridges, 'host', 'encounterspawn'), /unknown query verb/);
  await assert.rejects(() => ssAct(bridges, 'host', 'encounters'), /unknown action verb/);
});

const LIGHT_ID = 'light:01234567-89ab-4def-8123-0123456789ab';
function lightManifest() {
  return { campaignTimestamp: -55633163748062, count: 1, candidateCount: 1, truncated: false,
    lights: { [LIGHT_ID]: { id: LIGHT_ID, engineId: 'host-native-light', hostEntityId: 'native-host-light', managed: true,
      x: -62000.25, y: -45000, colorArgb: -1, frequencyMultMin: 0.7, frequencyMultMax: 1.3,
      frequencyChangeMult: 1, size: 120, detectedRange: 600, bonusMult: 1.5,
      remainingDays: 19.25, pointsOverride: -1, radius: 60, dweller: false,
      salvageSeed: '-9223372036854775808', despawning: false } }, state: { consumedCount: 2 } };
}

test('light query and native QA creation preserve arguments and refuse the wrong verb class', async (t) => {
  const table = lightManifest();
  const hostBridge = new MockBridge((request) => request.cmd === 'lights'
    ? { ok: true, data: { ...table, args: request.args } }
    : { ok: true, data: { createdCount: 3, args: request.args } });
  const guestBridge = new MockBridge((request) => request.cmd === 'lights'
    ? { ok: true, data: table } : { ok: false, error: 'IllegalStateException: lightspawn is host-only' });
  await hostBridge.start(); await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => { bridges.closeAll(); await hostBridge.stop(); await guestBridge.stop(); });
  assert.deepEqual((await ssDump(bridges, 'host', 'lights', { limit: 512 })).args, { limit: 512 });
  const args = { kind: 'cluster', x: -60000.5, y: -45000, seed: '-9223372036854775808' };
  assert.deepEqual(await ssAct(bridges, 'host', 'lightspawn', args), { createdCount: 3, args });
  await assert.rejects(() => ssAct(bridges, 'guest', 'lightspawn', args), /host-only/);
  await assert.rejects(() => ssDump(bridges, 'host', 'lightspawn'), /unknown query verb/);
  await assert.rejects(() => ssAct(bridges, 'host', 'lights'), /unknown action verb/);
});

test('lightgrantfault arm, status and disarm stay action-only and preserve opaque arguments and replies', async (t) => {
  const requestId = 'a6288349-e51d-4e20-867c-315c0da61599';
  const cases = [
    { args: { mode: 'arm', requestId }, reply: { qa: true, armed: true, tripped: false, requestId } },
    { args: { mode: 'status', requestId }, reply: { qa: true, armed: false, tripped: true, requestId,
      trip: { requestId, stage: 'after-native-grant' } } },
    { args: { mode: 'disarm', requestId }, reply: { qa: true, armed: false, tripped: true, requestId,
      disarmed: true } }
  ];
  const bridge = new MockBridge((request) => {
    assert.equal(request.cmd, 'lightgrantfault');
    const example = cases.find((item) => item.args.mode === request.args.mode);
    assert.ok(example, 'only the three explicit transport cases should reach this mock');
    return { ok: true, data: example.reply };
  });
  await bridge.start();
  const bridges = bridgesFor(bridge.port, bridge.port);
  t.after(async () => { bridges.closeAll(); await bridge.stop(); });

  assert.equal(ACTION_VERBS.filter((verb) => verb === 'lightgrantfault').length, 1);
  assert.ok(!QUERY_VERBS.includes('lightgrantfault'));
  assert.ok(!READ_ONLY_COMMANDS.has('lightgrantfault'), 'even status shares an arm/disarm verb, so cannot retry');
  for (const { args, reply } of cases) {
    assert.deepEqual(await ssAct(bridges, 'guest', 'lightgrantfault', args), reply);
    assert.deepEqual(bridge.requests.at(-1).args, args, 'MCP must not normalize or discard mode/request identity');
  }
  await assert.rejects(() => ssDump(bridges, 'guest', 'lightgrantfault', { mode: 'status' }),
    /unknown query verb "lightgrantfault"/);
  assert.equal(bridge.requests.length, cases.length, 'the query refusal must not reach the bridge');
});

test('lightgrantfault relays Host, invalid mode and invalid request refusals from the bridge', async (t) => {
  const hostError = 'IllegalStateException: lightgrantfault is guest-only';
  const modeError = 'IllegalArgumentException: lightgrantfault mode must be arm|status|disarm';
  const requestError = 'IllegalArgumentException: lightgrantfault requestId must be a UUID';
  const hostBridge = new MockBridge(() => ({ ok: false, error: hostError }));
  const guestBridge = new MockBridge((request) => ({ ok: false,
    error: request.args.mode === 'invalid-mode' ? modeError : requestError }));
  await hostBridge.start(); await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => { bridges.closeAll(); await hostBridge.stop(); await guestBridge.stop(); });
  const cases = [
    { instance: 'host', bridge: hostBridge,
      args: { mode: 'arm', requestId: 'a6288349-e51d-4e20-867c-315c0da61599' }, error: hostError },
    { instance: 'guest', bridge: guestBridge, args: { mode: 'invalid-mode', requestId: 'opaque-request' }, error: modeError },
    { instance: 'guest', bridge: guestBridge, args: { mode: 'arm', requestId: 'not-a-UUID' }, error: requestError }
  ];
  for (const { instance, bridge, args, error } of cases) {
    await assert.rejects(() => ssAct(bridges, instance, 'lightgrantfault', args), (caught) => {
      assert.ok(caught instanceof BridgeError);
      assert.equal(caught.instance, instance);
      assert.equal(caught.cmd, 'lightgrantfault');
      assert.equal(caught.bridgeError, error);
      return true;
    });
    assert.deepEqual(bridge.requests.at(-1).args, args, 'validation belongs to the Java bridge');
  }
  assert.equal(hostBridge.requests.length + guestBridge.requests.length, cases.length);
});

test('lightmessagehold keeps all modes action-only and preserves captured message receipts', async (t) => {
  const modes = [
    { mode: 'arm', stage: 'claim_reply', lightId: LIGHT_ID, seconds: 30 },
    { mode: 'status' }, { mode: 'release' }, { mode: 'drop' },
    { mode: 'arm', stage: 'consumption_request', lightId: LIGHT_ID, action: 'DWELLER', seconds: 600 }
  ];
  const receipt = { qa: true, armed: true, held: true, requestId: 'original-native-request',
    claimToken: 'original-native-token', suppressedRetries: 2 };
  const bridge = new MockBridge((request) => ({ ok: true, data: { ...receipt, args: request.args } }));
  await bridge.start();
  const bridges = bridgesFor(bridge.port, bridge.port);
  t.after(async () => { bridges.closeAll(); await bridge.stop(); });
  assert.ok(ACTION_VERBS.includes('lightmessagehold'));
  assert.ok(!QUERY_VERBS.includes('lightmessagehold'));
  assert.ok(!READ_ONLY_COMMANDS.has('lightmessagehold'));
  for (const args of modes) {
    assert.deepEqual(await ssAct(bridges, 'host', 'lightmessagehold', args), { ...receipt, args });
    assert.deepEqual(bridge.requests.at(-1).args, args);
  }
  await assert.rejects(() => ssDump(bridges, 'host', 'lightmessagehold', { mode: 'status' }), /unknown query verb/);
  assert.equal(bridge.requests.length, modes.length);
});

test('screen and light probes preserve nonce, deferred lifecycle and native tag evidence', async (t) => {
  const deferred = { pending: [], journal: [{ observationId: 'attempt-1', originalClaimToken: 'claim-1',
    state: 'cancelled', reason: 'light_fading', actionExecutionCount: 0 }], maxEvents: 256, evictedEvents: 0 };
  const screen = { lightInteraction: { claimState: { manualToken: 'claim-2' }, deferredActions: deferred,
    nativeLight: { complete: true, matches: 1, entities: [{ fadingOutAndExpiring: true }] } } };
  const lights = { ...lightManifest(), lightClaims: { preclaimToken: 'claim-2' }, deferredActions: deferred };
  const bridge = new MockBridge((request) => ({ ok: true, data: request.cmd === 'screen' ? screen : lights }));
  await bridge.start();
  const bridges = bridgesFor(bridge.port, bridge.port);
  t.after(async () => { bridges.closeAll(); await bridge.stop(); });
  assert.deepEqual(await ssDump(bridges, 'guest', 'screen', { lightId: LIGHT_ID }), screen);
  assert.deepEqual(await ssDump(bridges, 'guest', 'lights'), lights);
  assert.deepEqual(bridge.requests.map((request) => request.cmd), ['screen', 'lights']);
});

test('strict light diff excludes local identity metadata and actor-local counts only', () => {
  const host = lightManifest(); const guest = structuredClone(host);
  guest.lights[LIGHT_ID].engineId = 'guest-native-light';
  guest.state = { consumedCount: 100, pendingRequests: 4 };
  host.lightClaims = { manualToken: 'host-local-token' };
  guest.lightClaims = { preclaimToken: 'guest-local-token' };
  host.deferredActions = { pending: [], journal: [], evictedEvents: 0 };
  guest.deferredActions = { pending: [], journal: [{ reason: 'dialog_closed' }], evictedEvents: 4 };
  const result = diffLights(host, guest);
  assert.equal(result.status, 'PASS'); assert.equal(result.equal, true);
  assert.equal(result.calendarMatched, true); assert.equal(result.resolutionFailureCount, 0);
  assert.equal(result.counts.differing, 0); assert.ok(result.counts.host > 10);
  assert.deepEqual(result.ignored, ['engineId']);
  assert.equal(diffLights(host, guest, { ignore: [] }).equal, true);
});

test('strict light diff retains exact mismatch totals while bounding displayed recipe differences', () => {
  const host = lightManifest(); host.lights[LIGHT_ID].recipe = { nativeSeed: '9223372036854775806' };
  const guest = structuredClone(host); const row = guest.lights[LIGHT_ID];
  row.x += 1; row.colorArgb = -2; row.dweller = true; row.salvageSeed = '9223372036854775807';
  row.remainingDays -= 0.5; row.recipe.nativeSeed = '9223372036854775807';
  const result = diffLights(host, guest, { maxDifferences: 2 });
  assert.equal(result.status, 'FAIL'); assert.equal(result.equal, false);
  assert.equal(result.counts.differing, 6); assert.equal(result.differences.length, 2);
  assert.equal(result.truncated, true);
  assert.ok(result.differences.every((difference) => difference.path.startsWith(`$.lights.${LIGHT_ID}.`)));
  assert.equal(diffLights(host, guest).differences.some((d) => d.path.endsWith('.recipe.nativeSeed')), true);
});

test('strict light diff refuses incomplete or noncanonical manifests and malformed native recipes', () => {
  const host = lightManifest();
  for (const change of [
    (table) => { table.truncated = true; },
    (table) => { table.count = 0; },
    (table) => { table.candidateCount = 2; },
    (table) => { table.lights[LIGHT_ID].managed = false; },
    (table) => { table.lights[LIGHT_ID].id = 'light:invalid'; },
    (table) => { table.lights[LIGHT_ID].engineId = ''; },
    (table) => { delete table.lights[LIGHT_ID].hostEntityId; },
    (table) => { table.lights[LIGHT_ID].hostEntityId = ' '; },
    (table) => { table.lights[LIGHT_ID].hostEntityId = 123; },
    (table) => { delete table.lights[LIGHT_ID].remainingDays; },
    (table) => { table.lights[LIGHT_ID].x = NaN; },
    (table) => { table.lights[LIGHT_ID].remainingDays = -0.001; },
    (table) => { table.lights[LIGHT_ID].dweller = 'true'; },
    (table) => { table.lights[LIGHT_ID].salvageSeed = 123; },
    (table) => { table.lights[LIGHT_ID].salvageSeed = '9223372036854775808'; },
    (table) => { table.lights[LIGHT_ID].dweller = true; table.lights[LIGHT_ID].salvageSeed = null; }
  ]) {
    const malformed = structuredClone(host); change(malformed);
    assert.throws(() => diffLights(host, malformed), /lights.*(manifest|requires)/);
    assert.throws(() => diffLights(malformed, malformed), /lights.*(manifest|requires)/,
      'identically malformed manifests cannot produce PASS');
  }
  const duplicate = structuredClone(host);
  const otherId = 'light:11234567-89ab-4def-8123-0123456789ab';
  duplicate.lights[otherId] = { ...duplicate.lights[LIGHT_ID], id: otherId };
  duplicate.count = duplicate.candidateCount = 2;
  assert.throws(() => diffLights(duplicate, duplicate), /unique managed canonical identities/);
  duplicate.lights[otherId].engineId = 'another-local-engine-id';
  assert.throws(() => diffLights(duplicate, duplicate), /unique nonempty host entity identities/);
  assert.throws(() => diffLights(host, host, { tolerance: 1 }), /exact comparison/);
  assert.throws(() => diffLights(host, host, { ignore: ['x'] }), /cannot be ignored/);
  assert.throws(() => diffLights(host, host, { maxDifferences: 0 }), /maxDifferences/);
});

test('light diagnostics preserve negative fading lifetime while rejecting negative live lifetime', () => {
  const fading = lightManifest();
  fading.lights[LIGHT_ID].remainingDays = -0.0001;
  fading.lights[LIGHT_ID].despawning = true;
  assert.equal(diffLights(fading, structuredClone(fading)).status, 'PASS');
  const guest = structuredClone(fading); guest.lights[LIGHT_ID].remainingDays = -0.0002;
  const result = diffLights(fading, guest);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.differences[0].path, `$.lights.${LIGHT_ID}.remainingDays`);
  fading.lights[LIGHT_ID].despawning = false;
  assert.throws(() => diffLights(fading, fading), /invalid native recipe/);
});

test('dweller salvage seeds stay exact signed-64 strings and ordinary lights may omit the native seed', () => {
  const ordinary = lightManifest(); ordinary.lights[LIGHT_ID].salvageSeed = null;
  assert.equal(diffLights(ordinary, structuredClone(ordinary)).status, 'PASS');
  for (const seed of ['-9223372036854775808', '9223372036854775807']) {
    const dweller = lightManifest(); dweller.lights[LIGHT_ID].dweller = true;
    dweller.lights[LIGHT_ID].salvageSeed = seed;
    assert.equal(diffLights(dweller, structuredClone(dweller)).status, 'PASS');
  }
  const host = lightManifest(); host.lights[LIGHT_ID].dweller = true;
  host.lights[LIGHT_ID].salvageSeed = '9223372036854775806';
  const guest = structuredClone(host); guest.lights[LIGHT_ID].salvageSeed = '9223372036854775807';
  assert.equal(diffLights(host, guest).status, 'FAIL');
});

test('light membership differences are explicit and empty complete manifests are valid', () => {
  const host = lightManifest();
  const empty = { ...host, lights: {}, count: 0, candidateCount: 0 };
  const result = diffLights(host, empty);
  assert.equal(result.status, 'FAIL'); assert.equal(result.counts.differing, 1);
  assert.equal(result.differences[0].path, `$.lights.${LIGHT_ID}`);
  assert.equal(result.differences[0].missing, 'guest');
  assert.equal(diffLights(empty, structuredClone(empty)).status, 'PASS');
});

test('light clock mismatch is INCONCLUSIVE even when fields match or tolerance could hide the clock', () => {
  const host = lightManifest(); const guest = structuredClone(host); guest.campaignTimestamp++;
  const result = diffLights(host, guest);
  assert.equal(result.status, 'INCONCLUSIVE'); assert.equal(result.equal, false);
  assert.equal(result.calendarMatched, false); assert.equal(result.counts.differing, 0);
  guest.lights[LIGHT_ID].remainingDays -= 1;
  assert.equal(diffLights(host, guest).counts.differing, 1);
  assert.equal(diffLights(host, guest).status, 'INCONCLUSIVE');
  host.campaignTimestamp = guest.campaignTimestamp = Number.MAX_SAFE_INTEGER + 1;
  assert.equal(diffLights(host, guest).status, 'INCONCLUSIVE');
});

test('ss_diff lights uses the strict manifest and raw-calendar comparator', async (t) => {
  const host = lightManifest(); const guest = structuredClone(host); guest.lights[LIGHT_ID].engineId = 'guest-light';
  const hostBridge = new MockBridge(() => ({ ok: true, data: host }));
  const guestBridge = new MockBridge(() => ({ ok: true, data: guest }));
  await hostBridge.start(); await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => { bridges.closeAll(); await hostBridge.stop(); await guestBridge.stop(); });
  assert.equal((await ssDiff(bridges, 'lights', { limit: 512 })).status, 'PASS');
  guest.campaignTimestamp++;
  assert.equal((await ssDiff(bridges, 'lights')).status, 'INCONCLUSIVE');
  guest.campaignTimestamp = host.campaignTimestamp; guest.lights[LIGHT_ID].bonusMult++;
  assert.equal((await ssDiff(bridges, 'lights')).status, 'FAIL');
  guest.truncated = true;
  await assert.rejects(() => ssDiff(bridges, 'lights'), /complete untruncated manifest/);
});

function stormManifest(role = 'HOST') {
  return { available: true, role, timestamp: -55628015052062, revision: 7, generation: 3,
    commitTimestamp: -55628115052062, snapshotTimestamp: -55628015052062, intervalDurationDays: 2,
    width: 8, height: 4, gridHash: 'a'.repeat(64), trackerCount: 2, pendingControlCount: 0,
    cells: [
      { i: 2, j: 1, gridValue: 1, state: 'SIGNAL', epoch: 11,
        wait: 0, signal: 0.25, wane: 0, maxSignal: 1, maxWane: 0, timeScale: 1 },
      { i: 3, j: 1, gridValue: 0, state: 'ABSENT', epoch: 0,
        wait: 0, signal: 0, wane: 0, maxSignal: 0, maxWane: 0, timeScale: 0 }
    ] };
}

test('storm selectors validate global indices, bounds, uniqueness and explicit coverage', () => {
  assert.deepEqual(validateStormArgs(), { limit: 128, cells: [] });
  assert.deepEqual(validateStormArgs({ cells: ' 02, 1 ; 3,1 ', limit: 2 }),
    { limit: 2, cells: ['2,1', '3,1'] });
  for (const args of [null, [], { x: 100 }, { limit: '2' }, { limit: 0 }, { limit: 129 },
    { limit: 1.5 }, { cells: null }, { cells: ['2,1'] }, { cells: '2' }, { cells: '2,1;' },
    { cells: '-1,2' }, { cells: '2.1,1' }, { cells: '2,1;02,1' }, { cells: '2147483648,0' },
    { cells: '2,1;3,1', limit: 1 }, { cells: Array.from({ length: 129 }, (_, i) => `${i},0`).join(';') }]) {
    assert.throws(() => validateStormArgs(args), /storms/);
  }
});

test('malformed storm arguments are refused before any bridge request', async () => {
  const bridges = { get() { throw new Error('bridge must not be consulted'); } };
  await assert.rejects(() => ssDump(bridges, 'host', 'storms', { cells: '0,0;', limit: 2 }), /storms cells/);
  await assert.rejects(() => ssDiff(bridges, 'storms', { limit: 0 }), /storms limit/);
  await assert.rejects(() => ssAct(bridges, 'host', 'storms'), /unknown action verb/);
});

test('storm comparison is exact and order-independent at the same global indices', () => {
  const host = stormManifest(); const guest = stormManifest('GUEST');
  guest.cells.reverse(); guest.trackerCount = 3;
  const result = diffStorms(host, guest);
  assert.equal(result.status, 'PASS'); assert.equal(result.equal, true);
  assert.equal(result.comparedCellCount, 2);
  assert.deepEqual(result.sampleCoverage.commonGlobalCells, ['2,1', '3,1']);
  assert.equal(result.snapshots.guest.trackerCount, 3, 'local tracker census is diagnostic, not a global equality claim');
});

test('storm grid/generation and every native sampled timer remain gameplay comparisons', () => {
  const host = stormManifest();
  for (const mutate of [
    (table) => { table.gridHash = 'b'.repeat(64); }, (table) => { table.generation++; },
    (table) => { table.intervalDurationDays = 1.75; },
    (table) => { table.commitTimestamp--; }, (table) => { table.width++; },
    (table) => { table.cells[0].gridValue = 2; }, (table) => { table.cells[0].state = 'STORM'; },
    ...['epoch', 'wait', 'signal', 'wane', 'maxSignal', 'maxWane', 'timeScale'].map((field) =>
      (table) => { table.cells[0][field]++; })
  ]) {
    const guest = stormManifest('GUEST'); mutate(guest);
    const result = diffStorms(host, guest);
    assert.equal(result.status, 'FAIL'); assert.equal(result.equal, false);
    assert.ok(result.differences.length > 0);
  }
});

test('storm intervals must be valid when present and remain optional on legacy pairs', () => {
  const host = stormManifest(); const guest = stormManifest('GUEST');
  for (const value of [0, -1, null, NaN, Infinity, 1_000_001]) {
    guest.intervalDurationDays = value;
    assert.throws(() => diffStorms(host, guest), /intervalDurationDays/);
  }
  delete guest.intervalDurationDays;
  assert.equal(diffStorms(host, guest).status, 'FAIL');
  delete host.intervalDurationDays;
  assert.equal(diffStorms(host, guest).status, 'PASS');
});

test('local storm execution evidence is returned separately from shared-weather equality', () => {
  const host = stormManifest(); const guest = stormManifest('GUEST');
  host.execution = { enabled: true, sequence: 1, counts: { 'OWNER.velocityWrites': 1 },
    events: [{ fleetId: 'host-owner', action: 'velocityWrites' }] };
  guest.execution = { enabled: true, sequence: 0, counts: { 'OWNER.velocityWrites': 0 }, events: [] };
  assert.equal(diffStorms(host, guest).status, 'PASS');
  assert.equal(host.execution.counts['OWNER.velocityWrites'], 1);
  assert.equal(guest.execution.counts['OWNER.velocityWrites'], 0);
});

test('storm rows from different global cells never count as equal samples', () => {
  const host = stormManifest(); const guest = stormManifest('GUEST');
  for (const row of guest.cells) row.i += 2;
  const result = diffStorms(host, guest);
  assert.equal(result.status, 'INCONCLUSIVE'); assert.equal(result.equal, false);
  assert.equal(result.comparedCellCount, 0);
  assert.deepEqual(result.sampleCoverage.hostOnlyGlobalCells, ['2,1', '3,1']);
  assert.deepEqual(result.sampleCoverage.guestOnlyGlobalCells, ['4,1', '5,1']);
  assert.match(result.reason, /no common global/);
});

test('storm common-cell comparison reports one-sided sampling and missing explicit selectors', () => {
  const host = stormManifest(); const guest = stormManifest('GUEST'); guest.cells.pop();
  assert.equal(diffStorms(host, guest).status, 'PASS');
  assert.deepEqual(diffStorms(host, guest).sampleCoverage.hostOnlyGlobalCells, ['3,1']);
  const requested = diffStorms(host, guest, { requestedCells: ['2,1', '3,1'] });
  assert.equal(requested.status, 'INCONCLUSIVE');
  assert.deepEqual(requested.sampleCoverage.missingRequestedGlobalCells.guest, ['3,1']);
});

test('storm raw-clock or authoritative-anchor differences are explicitly inconclusive', () => {
  const host = stormManifest();
  for (const [mutate, reason] of [
    [(table) => { table.timestamp++; }, /raw campaign timestamps/],
    [(table) => { table.snapshotTimestamp--; }, /snapshot\/revision lag/],
    [(table) => { table.revision++; }, /snapshot\/revision lag/],
    [(table) => { table.pendingControlCount = 1; }, /controls are still pending/]
  ]) {
    const guest = stormManifest('GUEST'); mutate(guest);
    const result = diffStorms(host, guest);
    assert.equal(result.status, 'INCONCLUSIVE'); assert.equal(result.equal, false);
    assert.match(result.reason, reason);
  }
  const guest = stormManifest('GUEST'); guest.timestamp--;
  assert.match(diffStorms(host, guest).reason, /snapshot is ahead/);
});

test('matching older storm anchors can project to the query clock and report local lag', () => {
  const host = stormManifest(); const guest = stormManifest('GUEST');
  host.snapshotTimestamp -= 1000; guest.snapshotTimestamp -= 1000;
  const result = diffStorms(host, guest);
  assert.equal(result.status, 'PASS'); assert.equal(result.snapshotMatched, true);
  assert.equal(result.snapshots.host.localLagMillis, 1000);
  assert.equal(result.snapshots.guest.localLagMillis, 1000);
});

test('an unavailable storm World is distinct from an available quiet grid', () => {
  const host = stormManifest(); const guest = stormManifest('GUEST');
  guest.available = false;
  for (const key of ['timestamp', 'revision', 'generation', 'gridHash', 'cells']) delete guest[key];
  const result = diffStorms(host, guest);
  assert.equal(result.status, 'INCONCLUSIVE'); assert.equal(result.availability.guest, false);
  assert.match(result.reason, /not an empty grid/);
  const quietHost = stormManifest(); quietHost.trackerCount = 0; quietHost.cells.shift();
  const quietGuest = structuredClone(quietHost); quietGuest.role = 'GUEST';
  assert.equal(diffStorms(quietHost, quietGuest).status, 'PASS');
});

test('storm validation rejects malformed diagnostics even when both sides are equally broken', () => {
  for (const mutate of [
    (table) => { delete table.available; }, (table) => { table.role = 'NONE'; },
    (table) => { table.timestamp = '123'; }, (table) => { delete table.snapshotTimestamp; },
    (table) => { table.revision = -1; }, (table) => { table.gridHash = 'unavailable'; },
    (table) => { table.width = 0; }, (table) => { table.trackerCount = 100; },
    (table) => { table.pendingControlCount = -1; }, (table) => { table.cells = {}; },
    (table) => { table.cells.push({ ...table.cells[0] }); },
    (table) => { table.cells[0].i = table.width; }, (table) => { table.cells[0].gridValue = 3; },
    (table) => { table.cells[0].epoch = Number.MAX_SAFE_INTEGER + 1; },
    (table) => { table.cells[0].epoch = -1; }, (table) => { table.cells[0].timeScale = 101; },
    (table) => { table.cells[0].signal = 1_000_001; },
    (table) => { table.cells[0].signal = NaN; }, (table) => { table.cells[0].state = 'unknown'; },
    (table) => { delete table.cells[0].maxSignal; }, (table) => { table.cells[1].wait = 1; }
  ]) {
    const host = stormManifest(); mutate(host);
    const guest = structuredClone(host); guest.role = 'GUEST';
    assert.throws(() => diffStorms(host, guest), /storms/);
  }
});

test('storm comparison refuses tolerances/ignored gameplay fields and bounds its output', () => {
  const host = stormManifest(); const guest = stormManifest('GUEST');
  for (const options of [{ tolerance: 0.1 }, { tolerance: '0' }, { ignore: ['signal'] },
    { ignore: null }, { maxDifferences: 0 }, { maxDifferences: 1001 }]) {
    assert.throws(() => diffStorms(host, guest, options), /storms|maxDifferences/);
  }
  guest.cells[0].wait++; guest.cells[0].signal++;
  const result = diffStorms(host, guest, { tolerance: 0, ignore: [], maxDifferences: 1 });
  assert.equal(result.status, 'FAIL'); assert.equal(result.differences.length, 1);
  assert.equal(result.counts.differing, 2); assert.equal(result.truncated, true);
});

test('storm query/diff route only reads and preserves explicit coverage and bridge failures', async (t) => {
  const host = stormManifest(); const guest = stormManifest('GUEST'); let fail = false;
  const hostBridge = new MockBridge(() => ({ ok: true, data: host }));
  const guestBridge = new MockBridge(() => fail
    ? { ok: false, error: 'IllegalStateException: storm world unavailable' } : { ok: true, data: guest });
  await hostBridge.start(); await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => { bridges.closeAll(); await hostBridge.stop(); await guestBridge.stop(); });
  const args = { cells: '2,1;3,1', limit: 2 };
  assert.deepEqual(await ssDump(bridges, 'host', 'storms', args), host);
  assert.deepEqual(hostBridge.requests[0].args, args);
  assert.equal((await ssDiff(bridges, 'storms', args)).status, 'PASS');
  guest.cells.pop(); assert.equal((await ssDiff(bridges, 'storms', args)).status, 'INCONCLUSIVE');
  fail = true; await assert.rejects(() => ssDiff(bridges, 'storms'), BridgeError);
  assert.ok([...hostBridge.requests, ...guestBridge.requests].every((request) => request.cmd === 'storms'));
});

test('encounter diff compares canonical gameplay leaves and bounds precise mismatches', () => {
  const table = { truncated: false, encounters: { same: {
    optionalUniqueId: 'same', name: 'host name', catalogId: 'host catalog', threatTag: true,
    recipe: { effectiveSeed: '-9223372036854775808', entities: [{ role: 'SYSTEM', ordinal: 0, specId: 'frozen' }] },
    entities: { coopenc_same_system0: { present: true, canonicalResolves: true, locationResolves: true,
      x: 1, radius: 25, surveyLevel: 'FULL', orbit: { focusId: 'coopenc_same_system1', radius: 300 },
      conditions: ['cold'], hintFlags: { $visited: false } } }
  } } };
  const guest = structuredClone(table);
  guest.encounters.same.name = 'guest name'; guest.encounters.same.catalogId = 'guest catalog';
  assert.equal(diffEncounters(table, guest).equal, true);
  guest.encounters.same.recipe.entities[0].role = 'ANCHOR';
  guest.encounters.same.entities.coopenc_same_system0.canonicalResolves = false;
  guest.encounters.same.entities.coopenc_same_system0.radius = 30;
  const result = diffEncounters(table, guest, { maxDifferences: 2 });
  assert.equal(result.equal, false); assert.equal(result.counts.differing, 3);
  assert.equal(result.differences.length, 2); assert.equal(result.truncated, true);
  assert.ok(result.differences.some((difference) => difference.path.endsWith('.radius')));
  assert.ok(result.differences.every((difference) => difference.path.startsWith('$.encounters.same.')));
  assert.equal(diffEncounters(table, guest).differences.some((difference) => difference.path.endsWith('.role')), true);
});

test('composite encounter identities compare equal across local native ids and pseudo-token lookup failures', () => {
  const host = { truncated: false, encounters: { same: { optionalUniqueId: 'same', entities: {
    coopenc_same_system0: { entityId: 'coopenc_same_system0', engineId: 'host-planet', present: true,
      canonicalResolves: true, locationResolves: true, nativeSectorResolves: true,
      nativeSectorLookupError: null, nativeSectorLookupExempt: false, nativeSectorLookupClass: 'CAMPAIGN_ENTITY',
      orbit: { focusId: 'coopenc_same_system1', radius: 300 }, destinations: ['coopenc_same_jump_point0'] },
    coopenc_same_system1: { entityId: 'coopenc_same_system1', engineId: 'host-center', present: true,
      canonicalResolves: true, locationResolves: true, nativeSectorResolves: false,
      nativeSectorLookupError: 'ClassCastException: native Host token cannot cast',
      nativeSectorLookupExempt: true, nativeSectorLookupClass: 'LOCATION_TOKEN', targetId: 'coopenc_same_system0' }
  } } } };
  const guest = structuredClone(host);
  guest.encounters.same.entities.coopenc_same_system0.engineId = 'guest-planet';
  guest.encounters.same.entities.coopenc_same_system1.engineId = 'guest-center';
  guest.encounters.same.entities.coopenc_same_system1.nativeSectorResolves = true;
  guest.encounters.same.entities.coopenc_same_system1.nativeSectorLookupError = null;
  const result = diffEncounters(host, guest);
  assert.equal(result.equal, true); assert.equal(result.resolutionFailureCount, 0);
  assert.ok(result.ignored.includes('engineId'));
  assert.equal(diffEncounters(host, guest, { ignore: [] }).equal, true, 'local identity metadata is excluded independently of cosmetic options');
  guest.encounters.same.entities.coopenc_same_system0.orbit.focusId = 'coopenc_same_system2';
  assert.equal(diffEncounters(host, guest).equal, false, 'canonical orbit references remain gameplay fields');
});

test('identically broken canonical or location resolution cannot pass an encounter diff', () => {
  const broken = { truncated: false, encounters: { same: { entities: {
    coopenc_same_system0: { present: true, canonicalResolves: false, locationResolves: true },
    coopenc_same_system1: { present: false, canonicalResolves: false, locationResolves: false }
  } } } };
  const result = diffEncounters(broken, structuredClone(broken), { ignore: ['canonicalResolves'] });
  assert.equal(result.equal, false); assert.equal(result.counts.differing, 1); assert.equal(result.resolutionFailureCount, 2);
  assert.deepEqual(result.differences[0].failedInstances, ['host', 'guest']);
  assert.equal(result.differences[0].path, '$.encounters.same.entities.coopenc_same_system0.canonicalResolves');
  broken.encounters.same.entities.coopenc_same_system0.canonicalResolves = true;
  broken.encounters.same.entities.coopenc_same_system0.locationResolves = false;
  assert.equal(diffEncounters(broken, structuredClone(broken)).equal, false);
});

test('encounter diff refuses partial manifests and summarizes a missing whole instance', () => {
  const table = { truncated: false, encounters: { same: { recipe: { seed: '1' }, entities: {} } } };
  assert.throws(() => diffEncounters({ ...table, truncated: true }, table), /complete untruncated/);
  assert.throws(() => diffEncounters(table, {}), /complete untruncated/);
  assert.throws(() => diffEncounters(table, table, { maxDifferences: 0 }), /maxDifferences/);
  const missing = diffEncounters(table, { truncated: false, encounters: {} });
  assert.equal(missing.equal, false);
  assert.deepEqual(missing.differences[0], { path: '$.encounters.same', missing: 'guest',
    host: { kind: 'object', keys: ['recipe', 'entities'], keyCount: 2 } });
});

test('encounter ss_diff requires identical sample timestamps even with ignored timestamps', async (t) => {
  const hostBridge = new MockBridge(() => ({ ok: true, data: { campaignTimestamp: 123, truncated: false, encounters: {} } }));
  const guestBridge = new MockBridge(() => ({ ok: true, data: { campaignTimestamp: 124, truncated: false, encounters: {} } }));
  await hostBridge.start(); await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => { bridges.closeAll(); await hostBridge.stop(); await guestBridge.stop(); });
  await assert.rejects(() => ssDiff(bridges, 'encounters', {}, { ignore: ['campaignTimestamp'], tolerance: 1000 }), /unmatched campaign timestamps/);
});

test('streams dump and host triggers relay their results; guest trigger refusals reach the caller', async (t) => {
  const table = { campaignTimestamp: 123, count: 1, streams: {
    'host-7': { id: 'host-7', kind: 'SEASONAL', segmentCount: 3, params: { burnLevel: 30 },
      brightness: [{ distance: 0, brightness: 0.35 }] }
  } };
  const response = (request, instance) => {
    if (request.cmd === 'streams') return { ok: true, data: table };
    if (instance !== 'host') return { ok: false, error: 'IllegalStateException: stream triggers are host-only' };
    return { ok: true, data: request.cmd === 'streamadd' ? { invoked: true, month: 4 } : { started: 1 } };
  };
  const hostBridge = new MockBridge((request) => response(request, 'host'));
  const guestBridge = new MockBridge((request) => response(request, 'guest'));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssDump(bridges, 'guest', 'streams'), table);
  assert.deepEqual(await ssAct(bridges, 'host', 'streamadd'), { invoked: true, month: 4 });
  assert.deepEqual(await ssAct(bridges, 'host', 'streamdespawn'), { started: 1 });
  for (const verb of ['streamadd', 'streamdespawn']) {
    await assert.rejects(() => ssAct(bridges, 'guest', verb), /host-only/);
    await assert.rejects(() => ssDump(bridges, 'host', verb), /unknown query verb/);
  }
  await assert.rejects(() => ssAct(bridges, 'host', 'streams'), /unknown action verb/);
});

test('wreck query and native test actions preserve arguments and refuse the wrong tool class', async (t) => {
  const table = { campaignTimestamp: 123, count: 1, candidateCount: 1, truncated: false,
    wrecks: { 'wreck:a': { managed: true, engineId: 'native-7', salvageSeed: '-9223372036854775808' } } };
  const hostBridge = new MockBridge((request) => {
    if (request.cmd === 'wrecks') return { ok: true, data: table };
    return { ok: true, data: { command: request.cmd, args: request.args } };
  });
  const guestBridge = new MockBridge((request) => request.cmd === 'wreckspawn'
    ? { ok: false, error: 'IllegalStateException: wreckspawn is host-only' }
    : { ok: true, data: { command: request.cmd, args: request.args } });
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });
  assert.deepEqual(await ssDump(bridges, 'host', 'wrecks'), table);
  assert.deepEqual(await ssAct(bridges, 'host', 'wreckspawn', { anchor: 'guest' }),
    { command: 'wreckspawn', args: { anchor: 'guest' } });
  assert.deepEqual(await ssAct(bridges, 'guest', 'wreckconsume', { wreckId: 'wreck:a' }),
    { command: 'wreckconsume', args: { wreckId: 'wreck:a' } });
  await assert.rejects(() => ssAct(bridges, 'guest', 'wreckspawn'), /host-only/);
  await assert.rejects(() => ssAct(bridges, 'host', 'wrecks'), /unknown action verb/);
  for (const action of ['wreckspawn', 'wreckconsume']) {
    await assert.rejects(() => ssDump(bridges, 'guest', action), /unknown query verb/);
  }
});

test('stream diffs require timestamp pairing even if a tolerance or ignore list would hide it', async (t) => {
  const hostBridge = new MockBridge(() => ({ ok: true, data: {
    campaignTimestamp: 123, count: 0, streams: {}
  } }));
  let guestTimestamp = 124;
  const guestBridge = new MockBridge(() => ({ ok: true, data: {
    campaignTimestamp: guestTimestamp, count: 0, streams: {}
  } }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  await assert.rejects(() => ssDiff(bridges, 'streams', {}, {
    tolerance: 100, ignore: ['campaignTimestamp']
  }), /unmatched campaign timestamps.*shared pause/);
  guestTimestamp = undefined;
  await assert.rejects(() => ssDiff(bridges, 'streams'), /unmatched campaign timestamps/);
  guestTimestamp = 123;
  assert.equal((await ssDiff(bridges, 'streams')).equal, true);
});

test('paired stream diffs retain canonical identity, geometry and zero-brightness gap differences', async (t) => {
  const host = { campaignTimestamp: 123, count: 1, streams: { 'host-7': {
    id: 'host-7', kind: 'SEASONAL', segmentCount: 3, params: { burnLevel: 30 },
    segments: [{ x: 0, y: 0, width: 600, bMult: 0.5 }],
    brightness: [{ distance: 0, brightness: 0.35 }, { distance: 1000, brightness: 0 }]
  } } };
  const guest = structuredClone(host);
  guest.streams['host-7'].brightness[0].brightness = 0.38;
  guest.streams['host-7'].brightness[1].brightness = 0.08;
  guest.streams['host-7'].segments[0].width = 650;
  const hostBridge = new MockBridge(() => ({ ok: true, data: host }));
  const guestBridge = new MockBridge(() => ({ ok: true, data: guest }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  const compared = await ssDiff(bridges, 'streams', {}, { tolerance: 0.05 });
  assert.equal(compared.equal, false);
  assert.equal(compared.differences.length, 2);
  assert.ok(compared.differences.some((entry) => entry.path.includes('host-7') && entry.path.endsWith('.width')));
  assert.ok(compared.differences.some((entry) => entry.host === 0 && entry.guest === 0.08));
});

test('reuses one connection across sequential requests', async (t) => {
  const bridge = new MockBridge(() => ({ ok: true, data: {} }));
  await bridge.start();
  const client = clientFor(bridge);
  t.after(async () => {
    client.close();
    await bridge.stop();
  });

  await client.send('status');
  await client.send('status');
  await client.send('status');
  assert.equal(bridge.connections, 1, 'the bridge accepts one client at a time; do not churn connections');
});

test('surfaces the bridge error string on ok:false', async (t) => {
  const bridge = new MockBridge(() => ({ ok: false, error: 'IllegalArgumentException: no market with id nowhere' }));
  await bridge.start();
  const client = clientFor(bridge);
  t.after(async () => {
    client.close();
    await bridge.stop();
  });

  await assert.rejects(() => client.send('market', { marketId: 'nowhere' }), (err) => {
    assert.ok(err instanceof BridgeError);
    assert.equal(err.bridgeError, 'IllegalArgumentException: no market with id nowhere');
    assert.match(err.message, /no market with id nowhere/);
    return true;
  });
});

test('names the instance, the port and the launch switch when nothing is listening', async () => {
  const port = await freePort();
  const client = new BridgeClient({
    instance: 'guest',
    port,
    timeoutMs: 1000,
    hint: "Relaunch it with: launch-guest.ps1 -Bridge (that appends -Dcoop.debug.bridge=7802)."
  });

  await assert.rejects(() => client.send('status'), (err) => {
    assert.ok(err instanceof BridgeUnreachableError);
    assert.match(err.message, /bridge "guest"/);
    assert.match(err.message, new RegExp(`127\\.0\\.0\\.1:${port}`));
    assert.match(err.message, /-Bridge/);
    return true;
  });
});

// --------------------------------------------------------------------------
// Structural diff
// --------------------------------------------------------------------------

const FLEETS = {
  locationId: 'corvus',
  fleets: [
    {
      coopFleetId: 'cf-1',
      name: 'Hegemony Patrol',
      faction: 'hegemony',
      x: 100.5,
      y: -220.25,
      transponder: true,
      members: [
        { variantId: 'lasher_Standard', cr: 0.7, hullFraction: 1 },
        { variantId: 'lasher_Standard', cr: 0.7, hullFraction: 0.9 }
      ]
    },
    {
      coopFleetId: 'cf-2',
      name: 'Pirate Raiders',
      faction: 'pirates',
      x: -40,
      y: 12,
      transponder: false,
      members: [{ variantId: 'wolf_Assault', cr: 0.55, hullFraction: 1 }]
    },
    {
      coopFleetId: 'cf-3',
      name: 'Trade Convoy',
      faction: 'independent',
      x: 0,
      y: 0,
      transponder: true,
      members: []
    }
  ]
};

function reorderedFleets(mutate = () => {}) {
  const copy = structuredClone(FLEETS);
  copy.fleets = [copy.fleets[2], copy.fleets[0], copy.fleets[1]];
  mutate(copy);
  return copy;
}

test('order-insensitive on keyed collections: reordered fleets are equal', () => {
  const result = diffJson(FLEETS, reorderedFleets());
  assert.equal(result.equal, true);
  assert.deepEqual(result.differences, []);
  assert.equal(result.counts.host, result.counts.guest);
  assert.equal(result.counts.differing, 0);
});

test('catches a single changed field inside a reordered collection', () => {
  const guest = reorderedFleets((copy) => {
    copy.fleets.find((f) => f.coopFleetId === 'cf-2').members[0].cr = 0.31;
  });
  const result = diffJson(FLEETS, guest);

  assert.equal(result.equal, false);
  assert.equal(result.counts.differing, 1);
  assert.deepEqual(result.differences[0], {
    path: '$.fleets[coopFleetId=cf-2].members[0].cr',
    host: 0.55,
    guest: 0.31
  });
});

test('reports a collection member present on one side only', () => {
  const guest = reorderedFleets((copy) => {
    copy.fleets = copy.fleets.filter((f) => f.coopFleetId !== 'cf-3');
  });
  const result = diffJson(FLEETS, guest);

  assert.equal(result.differences.length, 1);
  assert.equal(result.differences[0].path, '$.fleets[coopFleetId=cf-3]');
  assert.equal(result.differences[0].missing, 'guest');
  assert.equal(result.differences[0].host.name, 'Trade Convoy');
});

test('reports a missing object key and a type change', () => {
  const guest = structuredClone(FLEETS);
  delete guest.fleets[0].transponder;
  guest.fleets[1].x = '-40';
  const result = diffJson(FLEETS, guest);

  const byPath = Object.fromEntries(result.differences.map((d) => [d.path, d]));
  assert.equal(byPath['$.fleets[coopFleetId=cf-1].transponder'].missing, 'guest');
  assert.match(byPath['$.fleets[coopFleetId=cf-2].x'].note, /number on host, string on guest/);
});

test('unkeyable arrays compare by index, so a reorder is a difference', () => {
  const host = { members: [{ cr: 0.7 }, { cr: 0.4 }] };
  const guest = { members: [{ cr: 0.4 }, { cr: 0.7 }] };
  assert.equal(pickKeyField(host.members, guest.members), null);
  assert.equal(diffJson(host, guest).counts.differing, 2);
});

test('tolerance suppresses float noise but not a real gap', () => {
  const host = { x: 100.5 };
  assert.equal(diffJson(host, { x: 100.5004 }, { tolerance: 0.001 }).equal, true);
  assert.equal(diffJson(host, { x: 100.5004 }).equal, false);
  assert.equal(diffJson(host, { x: 130 }, { tolerance: 0.001 }).equal, false);
});

test('counts report leaf values per side', () => {
  assert.equal(leafCount({ a: 1, b: { c: 2, d: [3, 4] }, e: [] }), 4);
  const result = diffJson({ a: 1 }, { a: 1, b: 2 });
  assert.deepEqual(result.counts, { host: 1, guest: 2, differing: 1 });
});

// --------------------------------------------------------------------------
// Ignored keys
// --------------------------------------------------------------------------

test('entity and screen diffs ignore native references while rejecting changed canonical references', async (t) => {
  const hostEntities = { entities: [{ id: 'coopenc_same_system1', engineId: 'host-body',
    orbitFocus: 'coopenc_same_system0', orbitFocusEngineId: 'host-center' }] };
  const guestEntities = { entities: [{ id: 'coopenc_same_system1', engineId: 'guest-body',
    orbitFocus: 'coopenc_same_system0', orbitFocusEngineId: 'guest-center' }] };
  const hostScreen = { interactionTargetId: 'coopenc_same_system1', interactionTargetEngineId: 'host-body' };
  const guestScreen = { interactionTargetId: 'coopenc_same_system1', interactionTargetEngineId: 'guest-body' };
  const hostBridge = new MockBridge((request) => ({ ok: true, data: request.cmd === 'entities' ? hostEntities : hostScreen }));
  const guestBridge = new MockBridge((request) => ({ ok: true, data: request.cmd === 'entities' ? guestEntities : guestScreen }));
  await hostBridge.start(); await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => { bridges.closeAll(); await hostBridge.stop(); await guestBridge.stop(); });
  assert.equal((await ssDiff(bridges, 'entities')).equal, true);
  assert.equal((await ssDiff(bridges, 'screen')).equal, true);
  guestEntities.entities[0].orbitFocus = 'coopenc_same_system2';
  const focusDiff = await ssDiff(bridges, 'entities');
  assert.equal(focusDiff.equal, false);
  assert.deepEqual(focusDiff.differences, [{ path: '$.entities[id=coopenc_same_system1].orbitFocus',
    host: 'coopenc_same_system0', guest: 'coopenc_same_system2' }]);
  guestScreen.interactionTargetId = 'coopenc_same_system2';
  const targetDiff = await ssDiff(bridges, 'screen');
  assert.equal(targetDiff.equal, false);
  assert.deepEqual(targetDiff.differences, [{ path: '$.interactionTargetId',
    host: 'coopenc_same_system1', guest: 'coopenc_same_system2' }]);
});

// The three payload shapes the live run tripped over. Everything here is per-instance except the
// coopFleetId keys and the visibility view, which is the point: with the default ignore list these
// two sides are equal, and without it every run reports the same three meaningless differences.
const FLEETS_HOST = {
  role: 'HOST',
  locationId: 'corvus',
  count: 2,
  fleets: [
    { coopFleetId: 'player:p-host', engineId: 'fleet_00a', name: 'Alice', isPlayer: true, x: 10, y: 20 },
    { coopFleetId: 'player:p-guest', engineId: 'fleet_11b', name: 'Bob', isPlayer: false, x: 30, y: 40 }
  ]
};

const FLEETS_GUEST = {
  role: 'GUEST',
  locationId: 'corvus',
  count: 2,
  // Same two logical fleets, opposite sides of the mirror, and engine ids assigned locally.
  fleets: [
    { coopFleetId: 'player:p-guest', engineId: 'fleet_77x', name: 'Bob', isPlayer: true, x: 30, y: 40 },
    { coopFleetId: 'player:p-host', engineId: 'fleet_88y', name: 'Alice', isPlayer: false, x: 10, y: 20 }
  ]
};

const VISIBILITY_HOST = {
  role: 'HOST',
  fleetId: '',
  lines: ['HOST visibility probe hostPlayerStr=180 fleets=2', '  H fleet_A "Patrol" visHost=SENSOR_CONTACT'],
  viewCount: 2,
  view: { fleet_A: 'SENSOR_CONTACT', fleet_B: 'NONE' }
};

const VISIBILITY_GUEST = {
  role: 'GUEST',
  fleetId: '',
  lines: ['GUEST visibility probe guestPlayerStr=120 mirrors=2', '  G fleet_A "Patrol" vis=SENSOR_CONTACT'],
  viewCount: 2,
  view: { fleet_A: 'SENSOR_CONTACT', fleet_B: 'NONE' }
};

test('role, engineId and lines are excluded by default', () => {
  const fleets = diffJson(FLEETS_HOST, FLEETS_GUEST);
  assert.deepEqual(fleets.ignored, DEFAULT_IGNORE_KEYS);
  assert.deepEqual(
    fleets.differences.map((d) => d.path).sort(),
    ['$.fleets[coopFleetId=player:p-guest].isPlayer', '$.fleets[coopFleetId=player:p-host].isPlayer'],
    'role and both engine ids are gone; only isPlayer is left, and it is not on the default list'
  );

  const visibility = diffJson(VISIBILITY_HOST, VISIBILITY_GUEST);
  assert.equal(visibility.equal, true, 'two probes describing the same fact in different sentences');
  assert.equal(visibility.counts.host, visibility.counts.guest);
});

test('an explicit ignore replaces the default rather than adding to it', () => {
  const result = diffJson(FLEETS_HOST, FLEETS_GUEST, { ignore: ['engineId'] });

  assert.equal(result.equal, false);
  assert.deepEqual(result.ignored, ['engineId']);
  assert.deepEqual(
    result.differences.map((d) => d.path).sort(),
    [
      '$.fleets[coopFleetId=player:p-guest].isPlayer',
      '$.fleets[coopFleetId=player:p-host].isPlayer',
      '$.role'
    ],
    'role came back because the caller took over the list'
  );
});

test('a per-instance field outside the default list is dropped by naming it', () => {
  const result = diffJson(FLEETS_HOST, FLEETS_GUEST, { ignore: [...DEFAULT_IGNORE_KEYS, 'isPlayer'] });
  assert.equal(result.equal, true);
});

test('an empty ignore list compares everything', () => {
  const result = diffJson(FLEETS_HOST, FLEETS_GUEST, { ignore: [] });

  const paths = result.differences.map((d) => d.path).sort();
  assert.deepEqual(paths, [
    '$.fleets[coopFleetId=player:p-guest].engineId',
    '$.fleets[coopFleetId=player:p-guest].isPlayer',
    '$.fleets[coopFleetId=player:p-host].engineId',
    '$.fleets[coopFleetId=player:p-host].isPlayer',
    '$.role'
  ]);
});

test('an ignored key cannot be the collection identity either', () => {
  // engineId sits in KEY_FIELDS ahead of most ids; keying on it would pair rows that are not the
  // same fleet and report every field of both as different.
  const host = [{ engineId: 'a', marketId: 'jangala', size: 6 }];
  const guest = [{ engineId: 'z', marketId: 'jangala', size: 6 }];
  assert.equal(pickKeyField(host, guest), 'engineId');
  assert.equal(pickKeyField(host, guest, new Set(['engineId'])), 'marketId');
  assert.equal(diffJson({ markets: host }, { markets: guest }).equal, true);
});

test('ignored keys do not inflate the leaf counts', () => {
  const result = diffJson({ role: 'HOST', a: 1 }, { role: 'GUEST', a: 1 });
  assert.deepEqual(result.counts, { host: 1, guest: 1, differing: 0 });
});

// --------------------------------------------------------------------------
// status.pause and markets shapes
// --------------------------------------------------------------------------

function statusFor(role, pause) {
  return {
    role,
    sessionActive: true,
    paused: true,
    sessionId: 's-1',
    localPlayerId: role === 'HOST' ? 'p-host' : 'p-guest',
    clock: { date: 'day 3, month 2, cycle 206', timestamp: 6_503_846_400_000 },
    playerFleet: { locationId: 'corvus', x: 10, y: 20 },
    pause
  };
}

const HOST_PAUSE = {
  blockingScreenOpen: false,
  hostIntent: false,
  guestIntent: true,
  guestKeyIntent: false,
  guestScreenIntent: true,
  eitherInCombat: false,
  effective: true
};

const MARKETS = {
  count: 2,
  markets: [
    { marketId: 'asharu', name: 'Asharu', factionId: 'independent', size: 4, locationId: 'askonia' },
    { marketId: 'jangala', name: 'Jangala', factionId: 'hegemony', size: 6, locationId: 'corvus' }
  ]
};

test('the host-only pause breakdown reads as missing on the guest, not as a value difference', () => {
  const result = diffJson(
    statusFor('HOST', HOST_PAUSE),
    statusFor('GUEST', { blockingScreenOpen: true })
  );

  const byPath = Object.fromEntries(result.differences.map((d) => [d.path, d]));
  assert.equal(byPath['$.pause.hostIntent'].missing, 'guest', 'only the host has an authority view');
  assert.equal(byPath['$.pause.effective'].missing, 'guest');
  assert.deepEqual(byPath['$.pause.blockingScreenOpen'], {
    path: '$.pause.blockingScreenOpen',
    host: false,
    guest: true
  });
  assert.equal(byPath['$.localPlayerId'].host, 'p-host');
});

const CARGO = {
  engineId: 'fleet_host_1',
  supplies: 120,
  fuel: 90,
  crew: 40,
  marines: 12,
  credits: 250000,
  cargoSpace: { capacity: 200, used: 150, free: 50 },
  fuelSpace: { capacity: 300, used: 90, free: 210 },
  personnel: { capacity: 200, used: 52, free: 148 },
  overloaded: false,
  over: []
};

test('cargo is a query verb, dumped whole and diffed like any other', async (t) => {
  const hostBridge = new MockBridge(() => ({ ok: true, data: CARGO }));
  // Same load, different engine id for the fleet: that id is per-instance and must not diff.
  const guestBridge = new MockBridge(() => ({ ok: true, data: { ...CARGO, engineId: 'fleet_guest_7' } }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssDump(bridges, 'host', 'cargo'), CARGO);
  assert.deepEqual(hostBridge.requests[0].args, {}, 'cargo takes no arguments');

  const equal = await ssDiff(bridges, 'cargo');
  assert.equal(equal.equal, true, 'engineId is dropped by the default ignore list');

  await assert.rejects(() => ssAct(bridges, 'host', 'cargo', {}), /unknown action verb "cargo"/);
});

test('a cargo divergence is reported per field, including the overload flag', () => {
  const result = diffJson(CARGO, {
    ...CARGO,
    supplies: 4,
    cargoSpace: { capacity: 200, used: 260, free: -60 },
    overloaded: true,
    over: ['cargoSpace']
  });

  const byPath = Object.fromEntries(result.differences.map((d) => [d.path, d]));
  assert.deepEqual(byPath['$.supplies'], { path: '$.supplies', host: 120, guest: 4 });
  assert.deepEqual(byPath['$.cargoSpace.free'], { path: '$.cargoSpace.free', host: 50, guest: -60 });
  assert.deepEqual(byPath['$.overloaded'], { path: '$.overloaded', host: false, guest: true });
  assert.equal(byPath['$.over[0]'].missing, 'host', 'an empty over list on one side reads as missing');
});

test('markets is a query verb, diffed by marketId', async (t) => {
  const hostBridge = new MockBridge(() => ({ ok: true, data: MARKETS }));
  const guestBridge = new MockBridge(() => ({
    ok: true,
    data: { count: 2, markets: [MARKETS.markets[1], MARKETS.markets[0]] }
  }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssDump(bridges, 'host', 'markets'), MARKETS);
  const result = await ssDiff(bridges, 'markets');
  assert.equal(result.equal, true, 'the economy is the same on both sides, whatever order it came in');
  await assert.rejects(() => ssAct(bridges, 'host', 'markets', {}), /unknown action verb "markets"/);
});

// --------------------------------------------------------------------------
// Tool layer
// --------------------------------------------------------------------------

function bridgesFor(hostPort, guestPort) {
  return new Bridges({
    STARSECTOR_MCP_HOST_PORT: String(hostPort),
    STARSECTOR_MCP_GUEST_PORT: String(guestPort),
    STARSECTOR_MCP_TIMEOUT_MS: '3000'
  });
}

test('ss_diff dumps both instances and diffs server-side', async (t) => {
  const hostBridge = new MockBridge(() => ({ ok: true, data: FLEETS }));
  const guestBridge = new MockBridge(() => ({
    ok: true,
    data: reorderedFleets((copy) => {
      copy.fleets.find((f) => f.coopFleetId === 'cf-1').x = 100.5 + 40;
    })
  }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  const result = await ssDiff(bridges, 'fleets', { locationId: 'corvus' });
  assert.equal(result.what, 'fleets');
  assert.deepEqual(result.args, { locationId: 'corvus' });
  assert.equal(result.equal, false);
  assert.deepEqual(result.differences, [
    { path: '$.fleets[coopFleetId=cf-1].x', host: 100.5, guest: 140.5 }
  ]);
  assert.deepEqual(hostBridge.requests[0].args, { locationId: 'corvus' });
  assert.deepEqual(guestBridge.requests[0].args, { locationId: 'corvus' });
});

test('ss_diff reports equal when both instances agree', async (t) => {
  const hostBridge = new MockBridge(() => ({ ok: true, data: FLEETS }));
  const guestBridge = new MockBridge(() => ({ ok: true, data: reorderedFleets() }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  const result = await ssDiff(bridges, 'fleets');
  assert.equal(result.equal, true);
  assert.equal(result.counts.differing, 0);
});

const COLONIZABLE = {
  fromLocationId: 'corvus',
  limit: 10,
  maxLy: 0,
  neutralOnly: false,
  candidateCount: 2,
  count: 2,
  planets: [
    {
      planetId: 'ancyra',
      name: 'Ancyra',
      type: 'terran',
      gasGiant: false,
      systemId: 'corvus',
      systemName: 'Corvus Star System',
      x: 8123.5,
      y: -2210.75,
      marketsInSystem: 1,
      distanceLy: 0,
      distanceSu: 1487.5,
      hazard: 1.25,
      surveyLevel: 'FULL',
      unexploredRuins: false,
      conditions: ['farmland_poor', 'habitable', 'ore_moderate']
    },
    {
      planetId: 'aleph_gas',
      name: 'Aleph',
      type: 'gas_giant',
      gasGiant: true,
      systemId: 'aleph',
      systemName: 'Aleph Star System',
      x: -400,
      y: 6100,
      marketsInSystem: 0,
      distanceLy: 5,
      distanceSu: 0,
      hazard: 1.5,
      surveyLevel: 'NONE',
      unexploredRuins: true,
      conditions: ['ruins_scattered', 'volatiles_plentiful']
    }
  ]
};

test('colonizable is a query verb, keyed by planetId and diffable across instances', async (t) => {
  const hostBridge = new MockBridge((request) =>
    request.cmd === 'colonizable'
      ? { ok: true, data: COLONIZABLE }
      : { ok: false, error: 'IllegalArgumentException: unknown command' }
  );
  // Same two planets, opposite order: worldgen agrees, the guest's walk just found them the other
  // way around. That must diff as equal.
  const guestBridge = new MockBridge(() => ({
    ok: true,
    data: { ...COLONIZABLE, planets: [COLONIZABLE.planets[1], COLONIZABLE.planets[0]] }
  }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssDump(bridges, 'host', 'colonizable', { limit: 3, maxLy: 8 }), COLONIZABLE);
  assert.deepEqual(hostBridge.requests[0].args, { limit: 3, maxLy: 8 });

  await ssDump(bridges, 'host', 'colonizable');
  assert.deepEqual(hostBridge.requests[1].args, {}, 'no args means the defaults, not a bad request');

  // neutralOnly is the mod's filter; the server passes it through rather than filtering client-side.
  await ssDump(bridges, 'host', 'colonizable', { neutralOnly: true, limit: 3 });
  assert.deepEqual(hostBridge.requests[2].args, { neutralOnly: true, limit: 3 });

  const result = await ssDiff(bridges, 'colonizable');
  assert.equal(result.equal, true, 'the same planets in a different order are not a divergence');

  // A read-only verb must stay out of ss_act, the same way markets does.
  await assert.rejects(() => ssAct(bridges, 'host', 'colonizable', {}), /unknown action verb "colonizable"/);
});

test('a colonizable divergence is reported per planet, not as one opaque array difference', () => {
  const guest = {
    ...COLONIZABLE,
    planets: [
      { ...COLONIZABLE.planets[0], surveyLevel: 'PRELIMINARY' },
      COLONIZABLE.planets[1]
    ]
  };

  const result = diffJson(COLONIZABLE, guest);

  assert.equal(result.equal, false);
  assert.deepEqual(result.differences, [
    {
      path: '$.planets[planetId=ancyra].surveyLevel',
      host: 'FULL',
      guest: 'PRELIMINARY'
    }
  ]);
});

test('the position and neutrality fields diff per planet like every other row field', () => {
  const occupied = {
    ...COLONIZABLE,
    planets: [{ ...COLONIZABLE.planets[0], marketsInSystem: 0 }, COLONIZABLE.planets[1]]
  };
  assert.deepEqual(diffJson(COLONIZABLE, occupied).differences, [
    { path: '$.planets[planetId=ancyra].marketsInSystem', host: 1, guest: 0 }
  ]);

  const drifted = {
    ...COLONIZABLE,
    planets: [{ ...COLONIZABLE.planets[0], x: 8124.25 }, COLONIZABLE.planets[1]]
  };
  assert.deepEqual(diffJson(COLONIZABLE, drifted).differences, [
    { path: '$.planets[planetId=ancyra].x', host: 8123.5, guest: 8124.25 }
  ]);
  // Planets orbit. x/y are ordinary numeric leaves, so a live position compare takes a tolerance
  // like every other one rather than needing its own ignore entry.
  assert.equal(diffJson(COLONIZABLE, drifted, { tolerance: 1 }).equal, true);
});

const LANDMARKS = {
  fromLocationId: 'corvus',
  kinds: ['hypershunt', 'cryosleeper'],
  limit: 25,
  maxLy: 12,
  candidateCount: 4,
  count: 2,
  landmarks: [
    {
      kind: 'cryosleeper',
      entityId: 'cryosleeper_calypso',
      name: 'Domain-era Cryosleeper "Calypso"',
      type: 'derelict_cryosleeper',
      systemId: 'system_a41c',
      systemName: 'Tuvalu Star System',
      hyperspace: false,
      x: -4120,
      y: 980,
      distanceLy: 6.82,
      distanceSu: 0,
      usable: true,
      benefitRangeLy: 10,
      minBenefitMult: 0.1
    },
    {
      kind: 'hypershunt',
      entityId: 'coronal_tap_1',
      name: 'Coronal Hypershunt',
      type: 'coronal_tap',
      systemId: 'system_0b3f',
      systemName: 'Naraka Star System',
      hyperspace: false,
      x: 2400,
      y: -60,
      distanceLy: 9.5,
      distanceSu: 0,
      usable: false,
      benefitRangeLy: 10
    }
  ]
};

test('landmarks is a query verb, keyed by entityId and diffable across instances', async (t) => {
  const hostBridge = new MockBridge((request) =>
    request.cmd === 'landmarks'
      ? { ok: true, data: LANDMARKS }
      : { ok: false, error: 'IllegalArgumentException: unknown command' }
  );
  // Same landmarks, opposite order: the two walks found them differently, which is not a divergence.
  const guestBridge = new MockBridge(() => ({
    ok: true,
    data: { ...LANDMARKS, landmarks: [LANDMARKS.landmarks[1], LANDMARKS.landmarks[0]] }
  }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  const args = { kinds: 'hypershunt,cryosleeper', maxLy: 12 };
  assert.deepEqual(await ssDump(bridges, 'host', 'landmarks', args), LANDMARKS);
  assert.deepEqual(hostBridge.requests[0].args, args, 'kinds is passed through verbatim');

  await ssDump(bridges, 'host', 'landmarks');
  assert.deepEqual(hostBridge.requests[1].args, {}, 'no args means every kind, not a bad request');

  assert.equal((await ssDiff(bridges, 'landmarks')).equal, true);
  await assert.rejects(() => ssAct(bridges, 'host', 'landmarks', {}), /unknown action verb "landmarks"/);
});

test('a landmark divergence is reported per entity, and a per-kind extra only where it exists', () => {
  const guest = {
    ...LANDMARKS,
    landmarks: [
      { ...LANDMARKS.landmarks[0], usable: false },
      LANDMARKS.landmarks[1]
    ]
  };

  const result = diffJson(LANDMARKS, guest);

  assert.deepEqual(result.differences, [
    { path: '$.landmarks[entityId=cryosleeper_calypso].usable', host: true, guest: false }
  ]);
  // minBenefitMult is on the cryosleeper and not the hypershunt; rows key by entityId, so an extra
  // that only some kinds carry never reads as a missing field.
  assert.equal(diffJson(LANDMARKS, LANDMARKS).equal, true);

  // x/y are the teleport-ready coordinates and diff per entity like the rest of the row.
  const moved = {
    ...LANDMARKS,
    landmarks: [{ ...LANDMARKS.landmarks[0], x: -4118 }, LANDMARKS.landmarks[1]]
  };
  assert.deepEqual(diffJson(LANDMARKS, moved).differences, [
    { path: '$.landmarks[entityId=cryosleeper_calypso].x', host: -4120, guest: -4118 }
  ]);
});

test('teleport relays both argument modes, including the mod\'s refusal of the two together', async (t) => {
  const jumped = {
    locationId: 'penelope',
    x: 3320,
    y: -1500,
    movedFrom: 'corvus',
    entityId: 'aztlan',
    entityName: 'Aztlan',
    transition: 'jump',
    pending: true
  };
  const placed = {
    locationId: 'corvus',
    x: 500,
    y: 250,
    movedFrom: 'corvus',
    entityId: '',
    entityName: '',
    transition: 'local',
    pending: false
  };
  const hostBridge = new MockBridge((request) => {
    if (request.cmd !== 'teleport') {
      return { ok: false, error: 'IllegalArgumentException: unknown command' };
    }
    const args = request.args ?? {};
    if (args.entityId && (args.x !== undefined || args.locationId !== undefined)) {
      return {
        ok: false,
        error:
          'IllegalArgumentException: teleport takes either entityId or x/y/locationId, not both; got entityId and x'
      };
    }
    return { ok: true, data: args.entityId ? jumped : placed };
  });
  const guestBridge = new MockBridge(() => ({ ok: true, data: placed }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssAct(bridges, 'host', 'teleport', { entityId: 'aztlan' }), jumped);
  assert.deepEqual(hostBridge.requests[0].args, { entityId: 'aztlan' }, 'entityId goes through verbatim');

  const local = await ssAct(bridges, 'host', 'teleport', { locationId: 'corvus', x: 500, y: 250 });
  assert.equal(local.transition, 'local', 'the original coordinate mode is unchanged');
  assert.deepEqual(hostBridge.requests[1].args, { locationId: 'corvus', x: 500, y: 250 });

  // Which argument combinations are legal is the mod's call, not the server's: the bad request has
  // to reach the bridge and come back as its refusal rather than being pre-judged here.
  await assert.rejects(
    () => ssAct(bridges, 'host', 'teleport', { entityId: 'aztlan', x: 5 }),
    /either entityId or x\/y\/locationId/
  );
  assert.deepEqual(hostBridge.requests[2].args, { entityId: 'aztlan', x: 5 });
});

test('expedition is an action verb, passed through with its optional factionId', async (t) => {
  const created = {
    role: 'HOST',
    factionId: 'hegemony',
    created: true,
    reasonCount: 3,
    reasonTypes: ['ANTI_FREE_PORT'],
    trackedBefore: true,
    ongoing: 1,
    targetMarketId: 'player_colony_1',
    targetMarketName: 'New Kaunas',
    etaDays: 47.315
  };
  const hostBridge = new MockBridge((request) =>
    request.cmd === 'expedition'
      ? { ok: true, data: created }
      : { ok: false, error: 'IllegalArgumentException: unknown command' }
  );
  const guestBridge = new MockBridge(() => ({
    ok: false,
    error: 'IllegalStateException: expedition is host-only: the guest\'s PunitiveExpeditionManager is suppressed (Phase 13)'
  }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssAct(bridges, 'host', 'expedition', { factionId: 'hegemony' }), created);
  assert.deepEqual(hostBridge.requests[0].args, { factionId: 'hegemony' });

  await ssAct(bridges, 'host', 'expedition');
  assert.deepEqual(hostBridge.requests[1].args, {}, 'no factionId means "pick one", not a missing argument');

  // The host-only refusal is the mod's to make; the server must relay it rather than pre-judge it.
  await assert.rejects(() => ssAct(bridges, 'guest', 'expedition', {}), /host-only.*suppressed/s);
  await assert.rejects(() => ssDump(bridges, 'host', 'expedition', {}), /unknown query verb "expedition"/);
});

test('netfault is an action verb on either instance, and its refusals are the mod\'s', async (t) => {
  const started = {
    mode: 'discard',
    endsAtMillis: 1_700_000_040_000,
    remainingSeconds: 40,
    armed: false,
    startsInSeconds: 0
  };
  // The 0.1.1 armed shape: the window is shifted by the delay, but the outage it promises is still
  // the 40 s that was asked for.
  const armed = {
    mode: 'discard',
    endsAtMillis: 1_700_000_045_000,
    remainingSeconds: 40,
    armed: true,
    startsInSeconds: 5
  };
  const respond = (request) => {
    if (request.cmd !== 'netfault') return { ok: false, error: 'IllegalArgumentException: unknown command' };
    if (request.args.mode === 'clear') {
      return { ok: true, data: { mode: 'clear', cleared: true, wasArmed: false } };
    }
    if (request.args.mode === 'discard') {
      if (request.args.delaySeconds > 60 || request.args.delaySeconds < 0) {
        return {
          ok: false,
          error: 'IllegalArgumentException: delaySeconds must be between 0 and 60, got '
            + request.args.delaySeconds
        };
      }
      return { ok: true, data: request.args.delaySeconds ? armed : started };
    }
    return {
      ok: false,
      error: 'IllegalArgumentException: netfault mode must be discard|loss|clear, got sever'
    };
  };
  const hostBridge = new MockBridge(respond);
  const guestBridge = new MockBridge(respond);
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssAct(bridges, 'host', 'netfault', { mode: 'discard', seconds: 40 }), started);
  assert.deepEqual(hostBridge.requests[0].args, { mode: 'discard', seconds: 40 });

  // No role gate: either side can be the one that goes deaf, and a symmetric outage is both.
  assert.deepEqual(await ssAct(bridges, 'guest', 'netfault', { mode: 'discard', seconds: 40 }), started);

  assert.deepEqual(await ssAct(bridges, 'host', 'netfault', { mode: 'clear' }), {
    mode: 'clear',
    cleared: true,
    wasArmed: false
  });

  // 0.1.1 arming: delaySeconds rides through untouched, and the armed reading comes back whole.
  assert.deepEqual(
    await ssAct(bridges, 'host', 'netfault', { mode: 'discard', seconds: 40, delaySeconds: 5 }),
    armed
  );
  assert.deepEqual(hostBridge.requests.at(-1).args, { mode: 'discard', seconds: 40, delaySeconds: 5 });

  // Duration, mode and delay validation is all the mod's: the server relays the refusal rather than
  // pre-judging any of it.
  await assert.rejects(
    () => ssAct(bridges, 'host', 'netfault', { mode: 'sever', seconds: 40 }),
    /must be discard\|loss\|clear/
  );
  await assert.rejects(
    () => ssAct(bridges, 'host', 'netfault', { mode: 'discard', seconds: 40, delaySeconds: 61 }),
    /delaySeconds must be between 0 and 60, got 61/
  );
  await assert.rejects(() => ssDump(bridges, 'host', 'netfault', {}), /unknown query verb "netfault"/);
});

test('memory reads and writes one campaign-memory key through ss_act on either role', async (t) => {
  // A stand-in for sector memory, one per instance: a write on the host is the host's until the mod
  // replicates it, which is exactly the thing the gate-flag smoke is checking.
  const memoryOf = () => {
    const stored = new Map();
    return (request) => {
      if (request.cmd !== 'memory') {
        return { ok: false, error: 'IllegalArgumentException: unknown command' };
      }
      const { scope, key, value } = request.args;
      if (!['global', 'player', 'entity'].includes(scope)) {
        return {
          ok: false,
          error: `IllegalArgumentException: unknown memory scope ${scope}; known scopes: global, player, entity`
        };
      }
      // The mod's normalisation: $global.canScanGates in a rule is sector memory's $canScanGates.
      const engineKey = '$' + String(key).replace(/^\$/, '').replace(/^global\./i, '');
      const slot = `${scope}:${request.args.entityId ?? ''}:${engineKey}`;
      const before = stored.has(slot) ? stored.get(slot) : null;
      if (value === undefined) {
        return {
          ok: true,
          data: {
            scope,
            key: engineKey,
            present: before !== null,
            value: before,
            type: before === null ? '' : before.constructor.name
          }
        };
      }
      stored.set(slot, value);
      return { ok: true, data: { scope, key: engineKey, before, after: value } };
    };
  };
  const hostBridge = new MockBridge(memoryOf());
  const guestBridge = new MockBridge(memoryOf());
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  // Read: the flag is not set yet, and the rules spelling resolves to the engine key.
  assert.deepEqual(
    await ssAct(bridges, 'host', 'memory', { scope: 'global', key: '$global.canScanGates' }),
    { scope: 'global', key: '$canScanGates', present: false, value: null, type: '' }
  );

  // Write: the gate-scan flag the At the Gates story would otherwise be the only source of.
  assert.deepEqual(
    await ssAct(bridges, 'host', 'memory', { scope: 'global', key: 'canScanGates', value: true }),
    { scope: 'global', key: '$canScanGates', before: null, after: true }
  );
  assert.deepEqual(hostBridge.requests.at(-1).args, {
    scope: 'global',
    key: 'canScanGates',
    value: true
  });

  // And the read after it sees the write, the way the smoke will.
  assert.deepEqual(
    await ssAct(bridges, 'host', 'memory', { scope: 'global', key: '$canScanGates' }),
    { scope: 'global', key: '$canScanGates', present: true, value: true, type: 'Boolean' }
  );

  // No role gate: the guest is where the replicated flag has to be read back.
  assert.deepEqual(
    await ssAct(bridges, 'guest', 'memory', { scope: 'global', key: 'canScanGates' }),
    { scope: 'global', key: '$canScanGates', present: false, value: null, type: '' }
  );

  // Entity scope, keyed per entity so two entities' copies of a key are not one slot.
  await ssAct(bridges, 'host', 'memory', {
    scope: 'entity',
    entityId: 'corvus_gate',
    key: '$gateScanned',
    value: true
  });
  assert.deepEqual(
    await ssAct(bridges, 'host', 'memory', { scope: 'entity', entityId: 'corvus_gate', key: 'gateScanned' }),
    { scope: 'entity', key: '$gateScanned', present: true, value: true, type: 'Boolean' }
  );

  // Scope validation is the mod's; the server relays the refusal rather than pre-judging it.
  await assert.rejects(
    () => ssAct(bridges, 'host', 'memory', { scope: 'fleet', key: 'x' }),
    /unknown memory scope fleet/
  );
  // It is an action verb, not a query one, even for a read: see ACTION_VERBS' note on the retry rule.
  await assert.rejects(() => ssDump(bridges, 'host', 'memory', {}), /unknown query verb "memory"/);
});

test('the 0.1.1 smoke verbs are split read vs action, and save is no longer a non-verb', async (t) => {
  for (const verb of ['entities', 'intel', 'feed', 'screen']) {
    assert.ok(QUERY_VERBS.includes(verb), `${verb} must be an ss_dump verb`);
    assert.ok(!ACTION_VERBS.includes(verb), `${verb} reads state; it must not be an ss_act verb`);
  }
  for (const verb of ['save', 'mark']) {
    assert.ok(ACTION_VERBS.includes(verb), `${verb} must be an ss_act verb`);
    assert.ok(!QUERY_VERBS.includes(verb), `${verb} does something; it must not be an ss_dump verb`);
  }
  assert.ok(!('save' in NON_VERBS), 'save is implemented now; the by-design refusal would be a lie');
  assert.ok('load' in NON_VERBS, 'there is still no programmatic load');

  const bridge = new MockBridge((request) => ({ ok: true, data: { saw: request.cmd } }));
  await bridge.start();
  const bridges = bridgesFor(bridge.port, bridge.port);
  t.after(async () => {
    bridges.closeAll();
    await bridge.stop();
  });

  await assert.rejects(() => ssDump(bridges, 'host', 'save', {}), /unknown query verb "save"/);
  await assert.rejects(() => ssAct(bridges, 'host', 'entities', {}), /unknown action verb "entities"/);
  await assert.rejects(
    () => ssAct(bridges, 'host', 'load', {}),
    /"load" is not a bridge verb by design: there is no programmatic load/
  );
});

test('entities, intel, feed and screen relay their args and diff across instances', async (t) => {
  const ENTITIES = {
    locationId: 'corvus',
    locationName: 'Corvus Star System',
    count: 2,
    truncated: false,
    entities: [
      { id: 'corvus_i', name: 'Jangala', kind: 'planet', x: 0, y: 0, hidden: false, marketId: 'jangala' },
      { id: 'pirate_base', name: 'Pirate Base', kind: 'base', x: 500, y: 0, hidden: true, marketId: 'market_pirate' }
    ]
  };
  const respond = (request) => {
    if (request.cmd === 'entities') return { ok: true, data: ENTITIES };
    if (request.cmd === 'intel') {
      return { ok: true, data: { count: 0, intel: [], hostileActivity: { present: false } } };
    }
    if (request.cmd === 'feed') {
      return {
        ok: true,
        data: {
          installed: true,
          sessionEnded: true,
          count: 1,
          lines: [{ atMillis: 5000, kind: 'partner-left', text: 'Co-op: Ayo left the game.', color: '' }]
        }
      };
    }
    if (request.cmd === 'screen') {
      return { ok: true, data: { state: 'CAMPAIGN', paused: true, dialogOpen: false, coreTab: null } };
    }
    return { ok: false, error: 'IllegalArgumentException: unknown command' };
  };
  const hostBridge = new MockBridge(respond);
  const guestBridge = new MockBridge(respond);
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssDump(bridges, 'host', 'entities', { system: 'corvus', kinds: ['base'] }),
    ENTITIES);
  assert.deepEqual(hostBridge.requests[0].args, { system: 'corvus', kinds: ['base'] });

  // The base's id is the thing the verb exists to produce, and ss_act teleport takes it.
  assert.equal(ENTITIES.entities[1].id, 'pirate_base');

  // includeClutter rides through untouched: the filter decision is the mod's, and the server must
  // not drop an argument it does not itself understand.
  await ssDump(bridges, 'host', 'entities', { system: 'askonia', includeClutter: true });
  assert.deepEqual(hostBridge.requests.at(-1).args, { system: 'askonia', includeClutter: true });

  const feed = await ssDump(bridges, 'guest', 'feed', { limit: 5 });
  assert.equal(feed.sessionEnded, true, 'the transcript outlives the session it describes');
  assert.equal(feed.lines[0].kind, 'partner-left');

  assert.equal((await ssDump(bridges, 'host', 'intel', {})).hostileActivity.present, false);
  assert.equal((await ssDump(bridges, 'host', 'screen', {})).paused, true);

  // Two engines listing the same system have to compare equal, keyed by entity id.
  assert.equal((await ssDiff(bridges, 'entities')).equal, true);
});

test('entities diffs are keyed by id, so two walks in different orders are not a divergence', async (t) => {
  const rows = [
    { id: 'corvus_i', kind: 'planet', hidden: false },
    { id: 'pirate_base', kind: 'base', hidden: true }
  ];
  const hostBridge = new MockBridge(() => ({ ok: true, data: { count: 2, entities: rows } }));
  const guestBridge = new MockBridge(() => ({
    ok: true,
    data: { count: 2, entities: [rows[1], { ...rows[0], hidden: true }] }
  }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  const diff = await ssDiff(bridges, 'entities');
  assert.equal(diff.equal, false);
  assert.deepEqual(diff.differences, [
    { path: '$.entities[id=corvus_i].hidden', host: false, guest: true }
  ]);
});

test('save and mark are action verbs, and the guest refusal is the mod\'s to make', async (t) => {
  const respond = (request, instance) => {
    if (request.cmd === 'mark') {
      return { ok: true, data: { atMillis: 1_700_000_000_000, text: request.args.text } };
    }
    if (request.cmd !== 'save') return { ok: false, error: 'IllegalArgumentException: unknown command' };
    if (instance === 'guest' && request.args.force !== true) {
      return {
        ok: false,
        error: 'IllegalStateException: guest saves are coordinated by the host\'s checkpoint;'
          + ' use save on the host (pass {"force":true} to save on the guest anyway)'
      };
    }
    return { ok: true, data: { requested: true, performed: true, role: instance.toUpperCase() } };
  };
  const hostBridge = new MockBridge((request) => respond(request, 'host'));
  const guestBridge = new MockBridge((request) => respond(request, 'guest'));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  assert.deepEqual(await ssAct(bridges, 'host', 'save', {}),
    { requested: true, performed: true, role: 'HOST' });
  await assert.rejects(
    () => ssAct(bridges, 'guest', 'save', {}),
    /guest saves are coordinated by the host's checkpoint/
  );
  assert.deepEqual(await ssAct(bridges, 'guest', 'save', { force: true }),
    { requested: true, performed: true, role: 'GUEST' });

  const marked = await ssAct(bridges, 'host', 'mark', { text: 'step 12 begins' });
  assert.equal(marked.text, 'step 12 begins');
  assert.equal(typeof marked.atMillis, 'number', 'the stamp is what lines the two logs up');
});

test('addship is an action verb, relaying the count and the refusals the mod makes', async (t) => {
  const added = {
    variantId: 'shuttle_Hauler',
    requested: 2,
    added: 2,
    members: [
      { memberId: 'member-1', variantId: 'shuttle_Hauler', hullId: 'shuttle', cr: 0.7 },
      { memberId: 'member-2', variantId: 'shuttle_Hauler', hullId: 'shuttle', cr: 0.7 }
    ],
    fleetSize: 3,
    fleetHashBefore: 'aaaa',
    fleetHashAfter: 'bbbb',
    fleetHashChanged: true
  };
  const hostBridge = new MockBridge((request) => {
    if (request.cmd !== 'addship') return { ok: false, error: 'IllegalArgumentException: unknown command' };
    if (request.args.variantId === 'shuttle_Hauler') return { ok: true, data: added };
    return {
      ok: false,
      error: `IllegalArgumentException: unknown variant ${request.args.variantId}; the fleet factory would substitute a placeholder hull rather than refuse it`
    };
  });
  await hostBridge.start();
  const bridges = bridgesFor(hostBridge.port, await freePort());
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
  });

  assert.deepEqual(await ssAct(bridges, 'host', 'addship', { variantId: 'shuttle_Hauler', count: 2 }), added);
  assert.deepEqual(hostBridge.requests[0].args, { variantId: 'shuttle_Hauler', count: 2 });

  await ssAct(bridges, 'host', 'addship', { variantId: 'shuttle_Hauler' });
  assert.deepEqual(hostBridge.requests[1].args, { variantId: 'shuttle_Hauler' }, 'count is optional');

  // Variant validation is the mod's: the server relays the refusal rather than keeping a ship list.
  await assert.rejects(
    () => ssAct(bridges, 'host', 'addship', { variantId: 'shuttle_Hauller' }),
    /unknown variant shuttle_Hauller/
  );
  await assert.rejects(() => ssDump(bridges, 'host', 'addship', {}), /unknown query verb "addship"/);
});

test('refuses the non-verbs with the reason, and unknown verbs with the verb list', async () => {
  const bridges = bridgesFor(1, 2);
  await assert.rejects(() => ssDump(bridges, 'host', 'buy', {}), /not a bridge verb by design.*PlayerMarketTransaction/s);
  await assert.rejects(() => ssAct(bridges, 'host', 'hire', {}), /not a bridge verb by design.*close-diff/s);
  await assert.rejects(() => ssDump(bridges, 'host', 'teleport', {}), /unknown query verb "teleport".*status, fleets/s);
  await assert.rejects(() => ssAct(bridges, 'host', 'fleets', {}), /unknown action verb "fleets".*teleport, pause/s);
  bridges.closeAll();
});

function clockAlignmentFixture({ hostTimestamp = -55_644_500_923_000,
  guestTimestamp = -55_644_499_345_400, onStatus, onAlign } = {}) {
  const statuses = { host: statusFor('HOST', { ...HOST_PAUSE }), guest: statusFor('GUEST', {}) };
  statuses.host.clock.timestamp = hostTimestamp;
  statuses.guest.clock.timestamp = guestTimestamp;
  const requests = [];
  const reads = { host: 0, guest: 0 };
  const bridges = { get(instance) {
    return { async send(cmd, args) {
      requests.push({ instance, cmd, args });
      if (cmd === 'status') {
        onStatus?.(instance, ++reads[instance], statuses);
        return structuredClone(statuses[instance]);
      }
      if (cmd === 'clockalign') {
        const beforeTimestamp = statuses[instance].clock.timestamp;
        if (onAlign) onAlign(instance, args, statuses);
        else statuses[instance].clock.timestamp = args.targetTimestamp;
        return { beforeTimestamp, afterTimestamp: statuses[instance].clock.timestamp,
          advanced: beforeTimestamp !== statuses[instance].clock.timestamp };
      }
      throw new Error(`unexpected clock alignment command ${cmd}`);
    } };
  } };
  return { bridges, statuses, requests };
}

test('ss_align_clocks advances only the lower clock to max, including negative timestamps and either role', async () => {
  for (const lower of ['host', 'guest']) {
    const low = -55_644_500_923_000;
    const high = -55_644_499_345_400;
    const fixture = clockAlignmentFixture({ hostTimestamp: lower === 'host' ? low : high,
      guestTimestamp: lower === 'guest' ? low : high });
    const result = await ssAlignClocks(fixture.bridges);
    assert.equal(result.sessionId, 's-1');
    assert.equal(result.targetTimestamp, high);
    assert.equal(result.alignedInstance, lower);
    assert.equal(result.advanced, true);
    assert.deepEqual(result.after, { host: high, guest: high });
    assert.deepEqual(fixture.requests.filter((request) => request.cmd !== 'status'),
      [{ instance: lower, cmd: 'clockalign', args: { targetTimestamp: high } }]);
    assert.equal(fixture.requests.filter((request) => request.cmd === 'status').length, 4,
      'both statuses are read before and after the single action');
  }
});

test('ss_align_clocks equal timestamps are a no-op with fresh two-instance verification', async () => {
  const timestamp = -55_644_499_345_400;
  const fixture = clockAlignmentFixture({ hostTimestamp: timestamp, guestTimestamp: timestamp });
  const result = await ssAlignClocks(fixture.bridges);
  assert.equal(result.alignedInstance, null);
  assert.equal(result.advanced, false);
  assert.deepEqual(result.before, result.after);
  assert.equal(fixture.requests.length, 4);
  assert.ok(fixture.requests.every((request) => request.cmd === 'status'));
});

test('ss_align_clocks refuses foreign or inactive sessions, wrong roles, unsafe clocks and missing shared pause before writes', async () => {
  const cases = [
    [(s) => { s.host.role = 'GUEST'; }, /host role HOST/],
    [(s) => { s.guest.role = 'HOST'; }, /guest role GUEST/],
    [(s) => { s.host.sessionActive = false; }, /active session/],
    [(s) => { s.guest.sessionActive = false; }, /active session/],
    [(s) => { s.guest.sessionId = 'foreign-session'; }, /same nonempty sessionId/],
    [(s) => { s.host.sessionId = s.guest.sessionId = ''; }, /same nonempty sessionId/],
    [(s) => { s.host.sessionId = s.guest.sessionId = '  '; }, /same nonempty sessionId/],
    [(s) => { s.host.sessionId = s.guest.sessionId = 17; }, /same nonempty sessionId/],
    [(s) => { delete s.host.sessionId; delete s.guest.sessionId; }, /same nonempty sessionId/],
    [(s) => { s.host.paused = false; }, /both campaigns paused/],
    [(s) => { s.guest.paused = false; }, /both campaigns paused/],
    [(s) => { s.host.pause.effective = false; }, /shared pause effective/],
    [(s) => { delete s.host.pause; }, /shared pause effective/],
    [(s) => { s.host.clock.timestamp = Number.MAX_SAFE_INTEGER + 1; }, /safe integer/],
    [(s) => { s.guest.clock.timestamp = 1.5; }, /safe integer/],
    [(s) => { s.host.clock.timestamp = '123'; }, /safe integer/],
    [(s) => { delete s.guest.clock.timestamp; }, /safe integer/]
  ];
  for (const [change, error] of cases) {
    const fixture = clockAlignmentFixture();
    change(fixture.statuses);
    await assert.rejects(() => ssAlignClocks(fixture.bridges), error);
    assert.ok(fixture.requests.every((request) => request.cmd === 'status'), 'a refused pair cannot write');
  }
});

test('ss_align_clocks accepts a one-day gap and refuses a larger gap without advancing', async () => {
  const allowed = clockAlignmentFixture({ hostTimestamp: -MS_PER_GAME_DAY, guestTimestamp: 0 });
  assert.equal((await ssAlignClocks(allowed.bridges)).after.host, 0);
  const oversized = clockAlignmentFixture({ hostTimestamp: -MS_PER_GAME_DAY - 1, guestTimestamp: 0 });
  await assert.rejects(() => ssAlignClocks(oversized.bridges), /exceeds one game day/);
  assert.ok(oversized.requests.every((request) => request.cmd === 'status'));
});

test('ss_align_clocks rejects readback drift, changed sessions or a released pause after the action', async () => {
  const cases = [
    [(s) => { s.host.clock.timestamp++; }, /readback differs from target/],
    [(s) => { s.host.clock.timestamp++; s.guest.clock.timestamp++; }, /readback differs from target/],
    [(s) => { s.guest.sessionId = 'foreign-session'; }, /same nonempty sessionId/],
    [(s) => { s.host.sessionId = s.guest.sessionId = 'new-session'; }, /same nonempty sessionId/],
    [(s) => { s.host.sessionActive = false; }, /active session/],
    [(s) => { s.guest.role = 'NONE'; }, /guest role GUEST/],
    [(s) => { s.host.paused = false; }, /both campaigns paused/],
    [(s) => { s.guest.paused = false; }, /both campaigns paused/],
    [(s) => { s.host.pause.effective = false; }, /shared pause effective/]
  ];
  for (const [change, error] of cases) {
    const fixture = clockAlignmentFixture({ onStatus(instance, count, statuses) {
      if (instance === 'host' && count === 2) change(statuses);
    } });
    await assert.rejects(() => ssAlignClocks(fixture.bridges), error);
    assert.equal(fixture.requests.filter((request) => request.cmd === 'clockalign').length, 1);
  }
  const ignored = clockAlignmentFixture({ onAlign() {} });
  await assert.rejects(() => ssAlignClocks(ignored.bridges), /readback differs from target/);
});

test('clockalign stays an action verb even when the target would be a no-op', async () => {
  const fixture = clockAlignmentFixture();
  assert.ok(ACTION_VERBS.includes('clockalign'));
  assert.ok(!QUERY_VERBS.includes('clockalign'));
  assert.ok(!READ_ONLY_COMMANDS.has('clockalign'));
  const result = await ssAct(fixture.bridges, 'host', 'clockalign',
    { targetTimestamp: fixture.statuses.host.clock.timestamp });
  assert.equal(result.advanced, false);
  await assert.rejects(() => ssDump(fixture.bridges, 'host', 'clockalign'), /unknown query verb/);
});

test('ss_advance_days unpauses, waits out the clock, and pauses again', async (t) => {
  const start = 1_000_000_000_000;
  const state = { timestamp: start, paused: true };
  const pauseCalls = [];

  const hostBridge = new MockBridge((request) => {
    if (request.cmd === 'pause') {
      state.paused = request.args.on === true || request.args.state === 'on';
      pauseCalls.push(state.paused ? 'on' : 'off');
      return { ok: true, data: { paused: state.paused } };
    }
    if (request.cmd === 'status') {
      if (!state.paused) state.timestamp += MS_PER_GAME_DAY * 0.25;
      return {
        ok: true,
        data: {
          role: 'HOST',
          sessionActive: true,
          paused: state.paused,
          clock: { date: `day ${Math.round((state.timestamp - start) / MS_PER_GAME_DAY)}`, timestamp: state.timestamp },
          playerFleet: { locationId: 'corvus', x: 0, y: 0 }
        }
      };
    }
    return { ok: false, error: 'IllegalArgumentException: unknown command' };
  });
  await hostBridge.start();
  const bridges = bridgesFor(hostBridge.port, await freePort());
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
  });

  const result = await ssAdvanceDays(bridges, 1, { pollMs: 1, timeoutSeconds: 10 });

  assert.equal(result.requestedDays, 1);
  assert.ok(result.achievedDays >= 1, `achieved ${result.achievedDays} days`);
  assert.equal(result.timedOut, false);
  assert.equal(result.repaused, true);
  assert.deepEqual(pauseCalls, ['off', 'on'], 'unpaused first, re-paused last');
  assert.equal(state.paused, true, 'the host is left paused');
  assert.equal(result.startDate, 'day 0');
});

test('ss_advance_days re-pauses and reports the timeout when the clock does not move', async (t) => {
  const hostBridge = new MockBridge((request) =>
    request.cmd === 'pause'
      ? { ok: true, data: {} }
      : { ok: true, data: { clock: { date: 'day 0', timestamp: 5 } } }
  );
  await hostBridge.start();
  const bridges = bridgesFor(hostBridge.port, await freePort());
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
  });

  const result = await ssAdvanceDays(bridges, 3, { pollMs: 1, timeoutSeconds: 1 });
  assert.equal(result.timedOut, true);
  assert.equal(result.achievedDays, 0);
  assert.equal(result.repaused, true);
  assert.equal(hostBridge.requests.filter((r) => r.cmd === 'pause').length, 2);
  assert.equal(result.stall.reason, 'unknown', 'nothing in either pause block explains this one');
});

test('a stalled advance names the guest screen that is holding the clock', async (t) => {
  // The case the live run hit blind: the clock did not move and there was no way to ask why.
  const hostBridge = new MockBridge((request) =>
    request.cmd === 'pause'
      ? { ok: true, data: {} }
      : {
          ok: true,
          data: statusFor('HOST', { ...HOST_PAUSE, guestIntent: false, guestScreenIntent: false })
        }
  );
  const guestBridge = new MockBridge(() => ({
    ok: true,
    data: statusFor('GUEST', { blockingScreenOpen: true })
  }));
  await hostBridge.start();
  await guestBridge.start();
  const bridges = bridgesFor(hostBridge.port, guestBridge.port);
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
    await guestBridge.stop();
  });

  const result = await ssAdvanceDays(bridges, 2, { pollMs: 1, timeoutSeconds: 1 });

  assert.equal(result.timedOut, true);
  assert.equal(result.stall.instance, 'guest');
  assert.equal(result.stall.reason, 'blockingScreenOpen');
  assert.equal(result.stall.pause.guest.blockingScreenOpen, true);
  assert.equal(result.repaused, true, 'the diagnosis must not cost the re-pause');
  assert.equal(result.achievedDays, 0);
  assert.equal(result.startDate, 'day 3, month 2, cycle 206', 'the existing fields are unchanged');
});

test('the host intent wins the stall diagnosis over a screen, and is read before the re-pause', async (t) => {
  const pauseCalls = [];
  const hostBridge = new MockBridge((request) => {
    if (request.cmd === 'pause') {
      pauseCalls.push(request.args.on);
      return { ok: true, data: {} };
    }
    return { ok: true, data: statusFor('HOST', { ...HOST_PAUSE, hostIntent: true }) };
  });
  await hostBridge.start();
  const bridges = bridgesFor(hostBridge.port, await freePort());
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
  });

  const result = await ssAdvanceDays(bridges, 1, { pollMs: 1, timeoutSeconds: 1 });

  assert.deepEqual(result.stall.instance, 'host');
  assert.equal(result.stall.reason, 'hostIntent');
  assert.equal(result.stall.pause.guest, null, 'an unreachable guest does not sink the diagnosis');
  assert.match(result.stall.unreachable.guest, /bridge "guest"/);
  assert.deepEqual(pauseCalls, [false, true]);
});

test('a completed advance carries no stall object', async (t) => {
  const start = 2_000_000_000_000;
  const state = { timestamp: start, paused: true };
  const hostBridge = new MockBridge((request) => {
    if (request.cmd === 'pause') {
      state.paused = request.args.on === true;
      return { ok: true, data: {} };
    }
    if (!state.paused) state.timestamp += MS_PER_GAME_DAY;
    return { ok: true, data: { clock: { date: 'day x', timestamp: state.timestamp } } };
  });
  await hostBridge.start();
  const bridges = bridgesFor(hostBridge.port, await freePort());
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
  });

  const result = await ssAdvanceDays(bridges, 1, { pollMs: 1, timeoutSeconds: 10 });

  assert.equal(result.timedOut, false);
  assert.equal(result.stall, undefined, 'nothing to diagnose when the clock moved');
});

test('ss_advance_days rejects a status payload with no clock timestamp', async (t) => {
  const hostBridge = new MockBridge(() => ({ ok: true, data: { role: 'HOST', sessionActive: false } }));
  await hostBridge.start();
  const bridges = bridgesFor(hostBridge.port, await freePort());
  t.after(async () => {
    bridges.closeAll();
    await hostBridge.stop();
  });

  await assert.rejects(() => ssAdvanceDays(bridges, 1, { pollMs: 1 }), /no numeric clock timestamp.*role, sessionActive/s);
});
