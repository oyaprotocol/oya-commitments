import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Interface, Wallet, id, toQuantity } from 'ethers';
import { decodeLedgerEvent } from '@oyaprotocol/ethereum';
import { verifySignedMessage } from '@oyaprotocol/messages';
import { logPositions } from '../src/ledger-log-positions.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';
import { SEPOLIA_DEFAULTS } from '../src/defaults.mjs';
import { createPeering } from '../src/replication/peers.mjs';
import { createMyceliumCheck } from '../src/mycelium/check.mjs';

const execute = promisify(execFile);
const api = '--api=/ip4/127.0.0.1/tcp/5001';
const roles = ['a', 'b', 'c', 'd'];
class FixtureFailure extends Error {}
let stage = 'prepare isolated Kubo repositories';

// The test profile clears bootstrap and delegated routers, disables mDNS and
// binds to loopback. Open only the swarm listener to the internal network.
const start = `
if [ ! -f /data/ipfs/config ]; then
    ipfs init --empty-repo --profile=test,announce-off
    ipfs config Addresses.API /ip4/127.0.0.1/tcp/5001
    ipfs config --json Addresses.Swarm '["/ip4/0.0.0.0/tcp/4001"]'
    ipfs config Routing.Type none
    ipfs config --json Swarm.Transports.Network.Relay false
    ipfs config --json Swarm.RelayClient.Enabled false
    ipfs config --json Swarm.RelayService.Enabled false
    ipfs config --json Swarm.EnableHolePunching false
    ipfs config AutoNAT.ServiceMode disabled
fi
exec ipfs daemon`;

async function fixture() {
    const worker = await readFile(new URL('../inbox/compose.worker.yaml', import.meta.url), 'utf8');
    const image = worker.match(/^ +image: (ipfs\/kubo:v[\d.]+@sha256:[a-f0-9]{64})$/m)?.[1];
    assert.ok(image, new FixtureFailure('Expected a digest-pinned worker Kubo image'));
    const services = {}, volumes = {};
    for (const role of roles) {
        volumes[role] = {};
        services[role] = {
            image, user: 'ipfs', entrypoint: ['/bin/sh', '-ec', start],
            volumes: [{ type: 'volume', source: role, target: '/data/ipfs' }],
            healthcheck: { test: ['CMD', 'ipfs', api, 'id'], interval: '1s', timeout: '3s', retries: 30 },
        };
    }
    return { services, volumes, networks: { default: { internal: true } } };
}

const evidence = { ...SEPOLIA_DEFAULTS, requestTimeoutMs: 20000,
    rpcUrl: 'http://127.0.0.1:9509/rpc', ipfsUrl: 'http://127.0.0.1:9509' };
function entry({ peer }, n) {
    return { nodeAddress: '0x' + String(n).repeat(40), url: `https://peer${n}.example/v1/jobs`,
        kubo: { peerId: peer, addrs: [`/ip4/11.22.33.${n}/tcp/4001`] } };
}

function finalized(cid, publisher) {
    const ledger = evidence.ledgerContract;
    const abi = new Interface(['event Log(address indexed node, bytes32 indexed cidKeccak256Hash, string cid)']);
    const block = { number: '0x1', hash: id('fixture block'), timestamp: '0x1', transactions: [id('fixture transaction')] };
    const position = { blockHash: block.hash, blockNumber: block.number,
        transactionHash: block.transactions[0], transactionIndex: '0x0' };
    const log = { ...position, address: ledger, removed: false, logIndex: '0x0',
        ...abi.encodeEventLog(abi.getEvent('Log'), [publisher, id(cid), cid]) };
    const receipt = { ...position, from: publisher, to: ledger, contractAddress: null, status: '0x1', gasUsed: '0x8000',
        cumulativeGasUsed: '0x8000', logsBloom: '0x' + '00'.repeat(256), logs: [log] };
    return { eth_chainId: toQuantity(evidence.chainId), eth_getBlockByNumber: block,
        eth_getTransactionReceipt: receipt, eth_getLogs: [log] };
}

async function message(publisher) {
    const author = Wallet.createRandom();
    const roster = [publisher, { nodeAddress: author.address, url: 'https://sender.example/v1/jobs', mycelium: true }];
    const text = publisher ? createMyceliumCheck({ day: '2026-12-01', roster, sender: author.address,
        settings: evidence }).signals[0].text : `Oya replication control ${randomUUID()}`;
    const bytes = Buffer.from(JSON.stringify({ text, signer: author.address, signature: await author.signMessage(text) }));
    return { bytes, cid: receiptBlockCid(bytes), signer: author.address };
}

async function run() {
    const project = `oya-replication-${randomUUID()}`;
    const directory = await mkdtemp(join(tmpdir(), `${project}-`));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(COMPOSE_|OYA_|IPFS_)/.test(key)));
    const compose = ['compose', '-p', project, '--env-file', 'empty.env', '-f', 'fixture.json'];
    let interrupted = false, started = false;
    const interrupt = () => { interrupted = true; };
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);

    async function docker(args, input, timeout = 20000) {
        const command = execute('docker', args, { cwd: directory, env, timeout, encoding: 'buffer' });
        // A failed Docker invocation may close stdin before consuming the block.
        if (input) {
            command.child.stdin.on('error', () => {});
            command.child.stdin.end(input);
        } else command.child.stdin.end();
        return (await command).stdout;
    }
    const manage = async (...args) => (await docker([...compose, ...args], undefined, 120000)).toString().trim();
    const ipfs = async (role, args, input) => {
        if (interrupted) throw new Error('Interrupted');
        return docker(['exec', '-i', role.container, 'ipfs', api, ...args], input);
    };
    const output = async (role, ...args) => (await ipfs(role, args)).toString().trim();
    const inspect = async container => JSON.parse(await docker(['inspect', '--type=container', container]))[0];
    async function up(role) {
        if (interrupted) throw new Error('Interrupted');
        await manage('up', '-d', '--wait', '--wait-timeout', '45', role);
        const container = await manage('ps', '-q', role);
        assert.match(container, /^[a-f0-9]{64}$/);
        const runtime = await inspect(container);
        assert.equal(runtime.Config.Labels['com.docker.compose.project'], project);
        const networks = Object.values(runtime.NetworkSettings.Networks);
        assert.equal(networks.length, 1);
        assert.equal(networks[0].NetworkID, network);
        assert.equal(Object.keys(runtime.HostConfig.PortBindings ?? {}).length, 0);
        const [repo] = runtime.Mounts;
        assert.ok(runtime.Mounts.length === 1 && repo.Destination === '/data/ipfs' &&
            repo.Type === 'volume' && repo.Name === `${project}_${role}`);
        const peer = await output({ container }, 'id', '-f=<id>');
        assert.ok(peer);
        return { container, peer, ip: networks[0].IPAddress, since: runtime.State.StartedAt };
    }
    async function onlyPeer(from, to) {
        const { Peers } = JSON.parse(await output(from, 'swarm', 'peers', '--direction', '--enc=json'));
        // Kubo reports the libp2p outbound direction as 2.
        assert.ok(Peers?.length === 1 && Peers[0].Peer === to.peer && Peers[0].Direction === 2,
            new FixtureFailure('Expected only the selected outbound peer'));
    }
    async function connect(from, to) {
        await output(from, 'swarm', 'connect', `/ip4/${to.ip}/tcp/4001/p2p/${to.peer}`);
        await onlyPeer(from, to);
    }
    async function expectMiss(role, cid, online = false) {
        const mode = online ? '--timeout=4s' : '--offline';
        const reason = online ? 'context deadline exceeded' : `block was not found locally (offline): ipld: could not find ${cid}`;
        try {
            await ipfs(role, [mode, 'block', 'get', cid]);
        } catch (error) {
            if (interrupted) throw new Error('Interrupted');
            assert.ok(error.code === 1 && !error.killed && error.stdout.length === 0,
                new FixtureFailure('Expected a clean Kubo miss with no block bytes'));
            assert.equal(error.stderr.toString().trim(), `Error: ${reason}`,
                new FixtureFailure('Expected Kubo’s miss error text'));
            return;
        }
        throw new FixtureFailure('Expected a miss but Kubo returned the block');
    }
    async function check(role, item, offline = false) {
        const bytes = await ipfs(role, [offline ? '--offline' : '--timeout=12s', 'block', 'get', item.cid]);
        assert.ok(bytes.equals(item.bytes), new FixtureFailure('Expected the exact original bytes'));
        assert.equal(receiptBlockCid(bytes), item.cid);
        assert.equal(verifySignedMessage(JSON.parse(bytes)).signer.toLowerCase(), item.signer.toLowerCase());
    }
    let built = false;
    const image = `${project}-node`;
    const stack = await fixture();
    const configure = () => writeFile(join(directory, 'fixture.json'), JSON.stringify(stack));
    async function replicate(a, b, publisher, ledger, bytes) {
        stage = 'start the packaged replica and loopback fixture';
        const server = await readFile(new URL('./replication-ledger.mjs', import.meta.url), 'utf8');
        const data = { evidence, ledger, bytes, ip: a.ip, localPeerId: b.peer, publishers: [publisher] };
        const base = { image, pull_policy: 'never', entrypoint: ['node'], read_only: true, cap_drop: ['ALL'],
            security_opt: ['no-new-privileges:true'], network_mode: 'service:b' };
        Object.assign(stack.volumes, { settings: {}, state: {} });
        stack.services.ledger = { ...base, volumes: ['settings:/home/node'],
            healthcheck: { interval: '1s', timeout: '3s', retries: 20,
                test: ['CMD', 'node', '-e', "require('node:net').connect(9509, '127.0.0.1').end()"] },
            command: ['--input-type=module', '-e', server, JSON.stringify(data)] };
        stack.services.replica = { ...base, volumes: ['settings:/config:ro', 'state:/home/node'] };
        await configure();
        const attach = () => manage('up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '30', 'ledger');
        async function logs() {
            const service = await manage('ps', '-q', '--status', 'running', 'ledger');
            assert.match(service, /^[a-f0-9]{64}$/);
            return (await docker(['logs', service])).toString().trim().split('\n');
        }
        const cli = async (command, limit) => JSON.parse(await manage('run', '--rm', '--no-deps', '-T', 'replica',
            'src/replication/main.mjs', command, '/config/' + limit, '/home/node/replica'));
        await attach();
        stage = 'check that a message over budget waits without a pin or a reported loss';
        await cli('init', 'small');
        const small = await cli('once', 'small');
        assert.equal(small.directorySha256, createHash('sha256').update(JSON.stringify([publisher])).digest('hex'));
        assert.partialDeepStrictEqual(small, { events: 1, scan: 'caught_up', peers: { peered: 1 },
            retention: { counts: { capacity: 1 }, missing: 0, reservedBytes: 0 } });
        await onlyPeer(b, a);
        assert.ok(!(await logs()).includes('pin/add'));
        stage = 'resume with the exact byte allowance';
        const pinned = { counts: { pinned: 1 }, oldest: null, reservedBytes: bytes };
        assert.partialDeepStrictEqual(await cli('once', 'exact'), { events: 1, scan: 'caught_up',
            peers: { peered: 1, connected: 1 }, retention: pinned });
        await onlyPeer(b, a);
        const calls = await logs();
        for (const method of ['eth_getLogs', 'swarm/peering/add', 'pin/add']) {
            assert.equal(calls.filter(call => call === method).length, 1);
        }
        await manage('stop', 'ledger');
        return async () => {
            stage = 'reattach to restarted Kubo with A offline';
            await attach();
            assert.partialDeepStrictEqual(await cli('once', 'exact'), { events: 1, retention: pinned,
                peers: { status: 'degraded', connected: 0, peered: 1 } });
            const calls = await logs();
            assert.ok(calls.includes('swarm/peering/add'));
            assert.ok(!calls.some(name => ['eth_getLogs', 'cat', 'pin/add'].includes(name)));
            await manage('stop', 'ledger');
        };
    }
    // Only the Ledger log and listed routes reach the reader. Route translation
    // maps the synthetic directory into the internal network, as on B.
    async function readFromDirectory(c, logs, directory, routes) {
        assert.equal(logPositions(logs, 1, 1, evidence.ledgerContract).length, 1);
        const { cid } = decodeLedgerEvent(logs[0], evidence.ledgerContract);
        createPeering({ directory, peerNodes: directory.map(p => p.nodeAddress), localPeerId: c.peer, evidence });
        const missed = [];
        for (const { kubo } of directory) {
            const peer = { peer: kubo.peerId, ip: routes.get(kubo.addrs[0]) ?? assert.fail('Unlisted route') };
            await connect(c, peer);
            await expectMiss(c, cid);
            try {
                const bytes = await ipfs(c, ['--timeout=5s', 'block', 'get', cid]);
                assert.equal(receiptBlockCid(bytes), cid);
                verifySignedMessage(JSON.parse(bytes));
                return { bytes, missed };
            } catch (error) {
                if (interrupted || error.code !== 1 || error.killed || error.stdout.length ||
                    error.stderr.toString().trim() !== 'Error: context deadline exceeded') throw error;
                missed.push(peer.peer);
                await output(c, 'swarm', 'disconnect', `/p2p/${peer.peer}`);
            }
        }
        throw new FixtureFailure('No selected peer returned the logged message');
    }
    let network;
    try {
        await configure();
        await writeFile(join(directory, 'empty.env'), '');
        console.log(`Starting disposable project ${project}`);
        stage = 'build the test image';
        await docker(['build', '-q', '-t', image, fileURLToPath(new URL('..', import.meta.url))], undefined, 300000);
        built = true;
        if (interrupted) throw new Error('Interrupted');
        started = true;
        await manage('create', 'a', 'b');
        const [bridge] = JSON.parse(await docker(['network', 'inspect', `${project}_default`]));
        assert.equal(bridge.Internal, true);
        network = bridge.Id;
        const a = await up('a'), b = await up('b');
        assert.ok(a.peer !== b.peer);
        stage = 'publish two signed messages and decode the fixture log';
        const publisher = entry(a, 1);
        const retained = await message(publisher), control = await message();
        for (const item of [retained, control]) {
            const cid = await ipfs(a, ['block', 'put', '--cid-codec=raw', '--pin'], item.bytes);
            assert.equal(cid.toString().trim(), item.cid);
        }
        const { cid } = retained;
        const ledger = finalized(cid, publisher.nodeAddress);
        console.log(`Synthetic Ledger block 1: ${cid}, SHA-256 ${createHash('sha256').update(retained.bytes).digest('hex')}`);
        await expectMiss(b, cid);
        const reattach = await replicate(a, b, publisher, ledger, retained.bytes.length);
        await check(b, retained, true);
        await expectMiss(b, control.cid);
        await check(b, control);
        console.log('B → A: one log, capacity pause, restart and one pin after verification');

        stage = 'replace B with A offline and read the last snapshot without Kubo';
        await manage('stop', 'a', 'b');
        assert.equal((await inspect(a.container)).State.Running, false);
        await manage('rm', '-f', 'b');
        const saved = JSON.parse(await docker(['run', '--rm', '--pull=never', '--network=none', '--read-only',
            '--cap-drop=ALL', '--security-opt=no-new-privileges:true', '--entrypoint=node',
            '--mount', `type=volume,src=${project}_state,dst=/home/node,readonly`, image,
            '/app/src/replication/main.mjs', 'status', '/home/node/replica']));
        assert.partialDeepStrictEqual(saved, { running: false,
            retention: { counts: { pinned: 1 }, reservedBytes: retained.bytes.length } });
        const replica = await up('b');
        assert.ok(replica.peer === b.peer && replica.since !== b.since);
        assert.notEqual(replica.container, b.container);
        for (const item of [retained, control]) await check(replica, item, true);
        stage = 'collect only the unpinned control and verify the surviving pin offline';
        const removed = await output(replica, 'repo', 'gc', '--quiet');
        assert.ok(removed.split('\n').includes(control.cid), new FixtureFailure('GC must remove the unpinned control'));
        assert.equal(await output(replica, 'pin', 'ls', '--type=recursive', '--quiet', cid), cid);
        await expectMiss(replica, control.cid);
        await check(replica, retained, true);
        console.log('A offline, B replaced: status readable without Kubo, control collected, pin verified offline');

        await reattach();
        console.log('B: peering restored, A disconnected, no replay, download or new pin');
        stage = 'start a fresh reader and a reachable peer without the message';
        const c = await up('c');
        const d = await up('d');
        assert.equal(new Set([a.peer, b.peer, c.peer, d.peer]).size, 4);
        await expectMiss(d, cid);
        const candidates = [entry(d, 2), entry(replica, 3)];
        const routes = new Map([[candidates[0].kubo.addrs[0], d.ip], [candidates[1].kubo.addrs[0], replica.ip]]);
        stage = 'retrieve from the directory without a holder hint';
        const result = await readFromDirectory(c, ledger.eth_getLogs, candidates, routes);
        assert.deepEqual(result, { bytes: retained.bytes, missed: [d.peer] });
        await expectMiss(d, cid);
        await onlyPeer(c, replica);
        console.log('C: first peer timed out, second returned the exact signed signal');
        await expectMiss(c, control.cid);
        // A timeout alone is inconclusive. GC and B's offline miss above establish removal.
        stage = 'confirm C cannot read the collected control';
        await expectMiss(c, control.cid, true);
        await expectMiss(c, control.cid);
        await onlyPeer(c, replica);
        stage = 'check the signed bytes offline after the independent read';
        await check(c, retained, true);
        await onlyPeer(c, replica);
        assert.equal((await inspect(a.container)).State.Running, false);
        console.log('C → B: cold offline misses, control unavailable online, signed bytes matched');
    } finally {
        if (started) {
            try { await manage('down', '--volumes', '--timeout', '5'); }
            catch {
                stage = `clean up ${project} (check Docker and retry Compose down with the saved fixture.json)`;
                throw new Error('Cleanup failed');
            }
        }
        if (built) await docker(['image', 'rm', image]);
        await rm(directory, { recursive: true, force: true });
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', interrupt);
    }
    if (interrupted) throw new Error('Interrupted');
}

try { await run(); }
catch (error) {
    // Never print the command, daemon output, peer addresses or generated identities.
    const reason = error.message === 'Interrupted' ? 'interrupted' : 'failed';
    console.error(`Replication test ${reason} during: ${stage}.`);
    if (error instanceof FixtureFailure) console.error(error.message);
    process.exitCode = 1;
}
