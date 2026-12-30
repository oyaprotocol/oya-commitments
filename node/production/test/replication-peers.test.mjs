import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { base58btc } from 'multiformats/bases/base58';
import { createPeering } from '../src/replication/peers.mjs';
import { myceliumAddresses } from '../src/public-settings.mjs';
import { peerDestination } from '../src/peers/send.mjs';

// Synthetic multihashes. Public-shaped literals go only to the recording transport.
const id = seed => base58btc.encode(Uint8Array.of(18, 32, ...Buffer.alloc(32, seed))).slice(1);
const localPeerId = id(1), operator = id(2);
const peerId = base58btc.encode(Uint8Array.of(0, 36, 8, 1, 18, 32, ...Buffer.alloc(32, 3))).slice(1);
const tcp = '/ip4/11.22.33.44/tcp/4001', quic = '/ip6/2606:4700::1111/udp/65535/quic-v1';
const legacy = { nodeAddress: '0x' + 'a'.repeat(40), url: 'https://inbox.example/v1/jobs' };
const remote = { ...legacy, nodeAddress: '0x' + 'b'.repeat(40), kubo: { peerId, addrs: [tcp, quic] } };
const other = { ...legacy, nodeAddress: '0x' + 'c'.repeat(40), mycelium: true,
    kubo: { peerId: id(4), addrs: ['/ip4/11.22.33.45/tcp/4001'] } };
const directory = [other, remote, legacy];
const evidence = { ipfsUrl: 'http://127.0.0.1:5001', ipfsAuthorization: 'fixture-only' };
const settings = { directory, localPeerId, peerNodes: [remote.nodeAddress], evidence };

test('the bundled snapshot validates and peering does not filter publishers or select senders', async () => {
    const bundled = JSON.parse(await readFile(new URL('../peers/testnet-directory.json', import.meta.url)));
    const { publishers } = createPeering({ ...settings, directory: bundled, peerNodes: [] });
    assert.deepEqual(publishers, bundled.map(record => record.nodeAddress.toLowerCase()).sort());
    assert.deepEqual(createPeering(settings).publishers, [legacy, remote, other].map(r => r.nodeAddress));
    assert.deepEqual(myceliumAddresses(directory), [other.nodeAddress]);
    assert.deepEqual(peerDestination(remote), { nodeAddress: remote.nodeAddress, origin: 'https://inbox.example' });
});

test('validate the entire snapshot and selection before any request, including unselected entries', () => {
    let calls = 0;
    const reject = override => assert.throws(() => createPeering({ ...settings, ...override },
        { fetchImpl: () => calls++ }), /^Error: Check the replication directory/);
    for (const ip of ['0.0.0.0', '10.1.1.1', '100.127.255.255', '127.0.0.1', '169.254.169.254',
        '172.31.255.254', '192.0.0.9', '192.0.2.3', '192.168.1.2', '198.19.0.1', '198.51.100.2',
        '203.0.113.2', '224.1.1.1', '255.255.255.255', '012.1.1.1', '333.1.1.1', '127.1',
        '::1', '::ffff:7f00:1', '64:ff9b::a00:1', '2::1', '200::1', '2001:1::1', '2001:db8::2',
        '2002:7f00:1::1', '2620:4f:8000::1', '3fff:abc::1', 'fc00::1', 'fe80::1', 'ff00::1']) {
        const route = `/ip${ip.includes(':') ? 6 : 4}/${ip}/tcp/4001`;
        reject({ directory: [remote, { ...other, kubo: { peerId: id(4), addrs: [route] } }] });
    }
    const route = '/ip4/11.22.33.44';
    for (const addrs of [null, [], [tcp, tcp], [1], [tcp + '/'], [tcp + '/p2p/' + peerId],
        [tcp + '/ws'], [quic + '/webtransport'], ['/dns4/node.example/tcp/4001'], [route + '/udp/1'],
        [route + '/udp/1/quic'], [tcp + '/quic-v1'], [route + '/tcp/-1'], [route + '/tcp/65536'],
        [route + '/tcp/0'], [route + '/tcp/01'], [route + '/tcp/1?arg=2'],
        [1, 2, 3, 4, 5].map(port => `${route}/tcp/${port}`)]) {
        reject({ directory: [{ ...remote, kubo: { peerId, addrs } }] });
    }
    for (const kubo of [null, {}, { ...remote.kubo, extra: true }, ...['', peerId.slice(1),
        'z' + peerId, id(3).slice(2), base58btc.encode(new Uint8Array(38)).slice(1), 1]
        .map(peerId => ({ peerId, addrs: [tcp] }))]) reject({ directory: [{ ...remote, kubo }] });
    const uppercase = remote.nodeAddress.replaceAll('b', 'B');
    for (const record of [{ ...legacy, nodeAddress: uppercase }, { ...legacy, kubo: { peerId, addrs: [quic] } },
        { ...legacy, kubo: { peerId: id(5), addrs: [tcp] } }, { ...legacy, mycelium: 'false' }]) {
        reject({ directory: [remote, record] });
    }
    for (const peerNodes of [undefined, [uppercase, remote.nodeAddress], [legacy.nodeAddress], ['0x' + 'd'.repeat(40)]]) {
        reject({ peerNodes });
    }
    for (const ipfsUrl of ['https://node.example', 'http://localhost', 'http://127.0.0.1/API',
        'http://127.0.0.1?arg=1', 'http://user@127.0.0.1']) reject({ evidence: { ipfsUrl } });
    assert.equal(calls, 0);
});

test('self and empty selections issue no RPCs', async () => {
    let calls = 0;
    for (const override of [{ localPeerId: peerId }, { peerNodes: [] }]) {
        const peers = createPeering({ ...settings, ...override }, { fetchImpl: () => calls++ });
        assert.deepEqual(await peers.reconcile(), { desired: 0, peered: 0, connected: 0, status: 'disabled' });
    }
    assert.equal(calls, 0);
});

function fixture(overrides = {}) {
    const state = { local: localPeerId, peered: [operator], connected: null, adds: [], calls: [], ...overrides };
    async function fetchImpl(url, options) {
        const { origin, pathname, searchParams } = new URL(url);
        state.calls.push([origin, pathname, options.method, options.redirect, options.headers.authorization]);
        if (state.changeAt === pathname) state.local = state.nextId;
        if (state.failure === pathname) return new Response('private details', { status: 503 });
        switch (pathname) {
            case '/api/v0/id': return Response.json({ ID: state.local });
            case '/api/v0/swarm/peering/ls': return Response.json({ Peers: state.peered?.map(ID => ({ ID })) });
            case '/api/v0/swarm/peering/add': {
                const routes = searchParams.getAll('arg');
                state.adds.push(routes);
                const ID = routes[0].split('/').at(-1);
                if (state.refuse !== ID) state.peered.push(ID);
                if (state.loseReply) throw new Error('private details');
                return Response.json({ ID, Status: 'success' });
            }
            case '/api/v0/swarm/peers': return Response.json({ Peers: state.connected });
            default: throw new Error();
        }
    }
    return { state, ...createPeering({ ...settings, peerNodes: state.selection ?? settings.peerNodes }, { fetchImpl }) };
}

test('add only missing identities, read back a lost reply and restore after a daemon restart', async () => {
    const { state, reconcile } = fixture({ loseReply: true });
    const pending = { desired: 1, peered: 1, connected: 0, status: 'degraded' };
    assert.deepEqual(await reconcile(), pending);
    const routes = [tcp, quic].map(route => `${route}/p2p/${peerId}`);
    assert.deepEqual(state.adds, [routes]);
    state.connected = [operator, peerId, peerId, other.kubo.peerId].map(Peer => ({ Peer }));
    assert.deepEqual(await reconcile(), { ...pending, connected: 1, status: 'connected' });
    assert.equal(state.adds.length, 1);
    state.peered = [operator];
    state.connected = [{ Peer: operator }];
    assert.deepEqual(await reconcile(), pending);
    assert.deepEqual(state.adds, [routes, routes]);
    assert.deepEqual(state.peered, [operator, peerId]);
    for (const [origin, path, ...options] of state.calls) {
        assert.equal(origin, evidence.ipfsUrl);
        assert.match(path, /^\/api\/v0\/(id|swarm\/(peers|peering\/(add|ls)))$/);
        assert.deepEqual(options, ['POST', 'error', 'fixture-only']);
    }
});

test('do not trust add success or count incidental connections as runtime peering', async () => {
    const { state, reconcile } = fixture({ refuse: peerId, connected: [{ Peer: peerId }],
        selection: [remote.nodeAddress, other.nodeAddress] });
    assert.deepEqual(await reconcile(), { desired: 2, peered: 1, connected: 1, status: 'degraded' });
    assert.deepEqual(state.peered, [operator, other.kubo.peerId]);
    state.refuse = null;
    assert.equal((await reconcile()).peered, 2);
    assert.equal(state.adds.length, 3);
});

test('stop before writes on identity change or unreadable membership, distinguish unknown from zero', async () => {
    const { state, reconcile } = fixture({ local: operator });
    const unknown = { desired: 1, peered: null, connected: null, status: 'unavailable' };
    assert.deepEqual(await reconcile(), { ...unknown, status: 'identity_mismatch' });
    state.local = localPeerId;
    state.peered = null;
    assert.deepEqual(await reconcile(), unknown);
    state.peered = ['bad id'];
    assert.deepEqual(await reconcile(), unknown);
    state.failure = '/api/v0/swarm/peering/ls';
    assert.deepEqual(await reconcile(), unknown);
    assert.equal(state.adds.length, 0);
    state.peered = [peerId];
    state.failure = '/api/v0/swarm/peers';
    assert.deepEqual(await reconcile(), { ...unknown, peered: 1 });
    assert.equal(state.adds.length, 0);
});

test('if another Kubo answers the peer list, the watcher stops before adding any peers', async () => {
    const { state, reconcile } = fixture({ changeAt: '/api/v0/swarm/peering/ls', nextId: operator });
    const result = await reconcile();
    assert.equal(state.adds.length, 0);
    assert.deepEqual(result, { desired: 1, peered: null, connected: null, status: 'identity_mismatch' });
});

test('after a lost reply, the watcher stops before adding the next peer to a replacement Kubo', async () => {
    const { state, reconcile } = fixture({ selection: [remote.nodeAddress, other.nodeAddress],
        loseReply: true, changeAt: '/api/v0/swarm/peering/add', nextId: operator });
    const result = await reconcile();
    assert.equal(state.adds.length, 1);
    assert.deepEqual(result, { desired: 2, peered: null, connected: null, status: 'identity_mismatch' });
});

test('the watcher withholds both counts if it cannot confirm which Kubo reported them', async () => {
    for (const [nextId, status] of [[operator, 'identity_mismatch'], ['bad id', 'unavailable']]) {
        const { state, reconcile } = fixture({ peered: [peerId], connected: [{ Peer: peerId }],
            changeAt: '/api/v0/swarm/peers', nextId });
        const unknown = { desired: 1, peered: null, connected: null, status };
        assert.deepEqual(await reconcile(), unknown);
        state.local = localPeerId;
        state.failure = '/api/v0/swarm/peers';
        assert.deepEqual(await reconcile(), unknown);
    }
});

test('cancel an in-flight read before the first add and bound untrusted RPC responses', async () => {
    const controller = new AbortController();
    const paths = [];
    const peers = createPeering(settings, { fetchImpl: async (url, { signal }) => {
        const path = new URL(url).pathname;
        paths.push(path);
        if (path === '/api/v0/id') return Response.json({ ID: localPeerId });
        return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('private details')));
            controller.abort();
        });
    } });
    await assert.rejects(peers.reconcile(controller.signal), { name: 'AbortError' });
    assert.deepEqual(paths, ['/api/v0/id', '/api/v0/swarm/peering/ls']);
    const oversized = createPeering(settings, { fetchImpl: async () =>
        Response.json({ ID: localPeerId, padding: 'x'.repeat(131072) }) });
    assert.deepEqual(await oversized.reconcile(), { desired: 1, peered: null, connected: null, status: 'unavailable' });
});

test('cancelling the connection read rejects instead of reporting partial counts', async () => {
    const controller = new AbortController();
    const paths = [];
    const peers = createPeering(settings, { fetchImpl: async url => {
        const path = new URL(url).pathname;
        paths.push(path);
        if (path === '/api/v0/id') return Response.json({ ID: localPeerId });
        if (path === '/api/v0/swarm/peering/ls') return Response.json({ Peers: [{ ID: peerId }] });
        controller.abort();
        throw controller.signal.reason;
    } });
    await assert.rejects(peers.reconcile(controller.signal), { name: 'AbortError' });
    assert.deepEqual(paths, ['/api/v0/id', '/api/v0/swarm/peering/ls', '/api/v0/swarm/peers']);
});

test('watch reconciles immediately and on the next minute, then stops', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { watch, state } = fixture({ failure: '/api/v0/id' });
    const controller = new AbortController();
    const stream = watch(controller.signal);
    assert.equal((await stream.next()).value.status, 'unavailable');
    state.failure = null;
    const next = stream.next();
    t.mock.timers.tick(59000);
    assert.equal(state.calls.length, 1);
    t.mock.timers.tick(1000);
    assert.equal((await next).value.status, 'degraded');
    assert.equal(state.adds.length, 1);
    controller.abort();
    assert.ok((await stream.next()).done);
});
