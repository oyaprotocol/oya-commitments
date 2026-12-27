import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Interface, Wallet, id } from 'ethers';
import { decodeLedgerEvent, requestEthereumJsonRpc } from '@oyaprotocol/ethereum';
import { verifySignedMessage } from '@oyaprotocol/messages';
import { logPositions } from '../src/ledger-log-positions.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';

const execute = promisify(execFile);
const api = '--api=/ip4/127.0.0.1/tcp/5001';
const roles = ['a', 'b', 'c'];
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

// One finalized Ethereum block and one Log, in memory. Only the message CID
// crosses from this fixture to the reader. All content reads go through Kubo.
async function loggedCid(cid) {
    const ledger = '0x' + '11'.repeat(20), publisher = '0x' + '22'.repeat(20);
    const abi = new Interface(['event Log(address indexed node, bytes32 indexed cidKeccak256Hash, string cid)']);
    const block = { number: '0x1', hash: id('fixture block') };
    const log = { address: ledger, blockHash: block.hash, blockNumber: block.number, removed: false,
        transactionHash: id('fixture transaction'), logIndex: '0x0',
        ...abi.encodeEventLog(abi.getEvent('Log'), [publisher, id(cid), cid]) };
    const rpc = async (method, params) => (await requestEthereumJsonRpc({
        config: { url: 'https://fixture.invalid', headers: {}, timeoutMs: 1000, maxRetries: 0, retryDelayMs: 0 },
        method, params, fetch: async (_, request) => {
            const call = JSON.parse(request.body);
            if (call.method === 'eth_getBlockByNumber') assert.deepEqual(call.params, ['finalized', false]);
            else {
                assert.equal(call.method, 'eth_getLogs');
                assert.deepEqual(call.params, [{ address: ledger, fromBlock: block.number, toBlock: block.number }]);
            }
            return Response.json({ jsonrpc: '2.0', id: call.id, result: call.method === 'eth_getLogs' ? [log] : block });
        },
    })).result;
    const head = await rpc('eth_getBlockByNumber', ['finalized', false]);
    const logs = await rpc('eth_getLogs', [{ address: ledger, fromBlock: head.number, toBlock: head.number }]);
    assert.equal(logPositions(logs, 1, 1, ledger).length, 1);
    assert.equal(logs[0].blockHash, head.hash);
    const event = decodeLedgerEvent(logs[0], ledger);
    assert.equal(event.node, publisher);
    return event.cid;
}

async function message(kind) {
    const author = Wallet.createRandom();
    const text = `Oya replication ${kind} ${randomUUID()}`;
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
    let network;
    try {
        await writeFile(join(directory, 'fixture.json'), JSON.stringify(await fixture()));
        await writeFile(join(directory, 'empty.env'), '');
        console.log(`Starting disposable project ${project}`);
        started = true;
        await manage('create', 'a', 'b');
        const [bridge] = JSON.parse(await docker(['network', 'inspect', `${project}_default`]));
        assert.equal(bridge.Internal, true);
        network = bridge.Id;
        const a = await up('a'), b = await up('b');
        assert.ok(a.peer !== b.peer);
        stage = 'publish two signed messages and decode the fixture log';
        const retained = await message('retained'), control = await message('control');
        for (const item of [retained, control]) {
            const cid = await ipfs(a, ['block', 'put', '--cid-codec=raw', '--pin'], item.bytes);
            assert.equal(cid.toString().trim(), item.cid);
        }
        const cid = await loggedCid(retained.cid);
        assert.equal(cid, retained.cid);
        console.log(`Synthetic Ledger block 1: ${cid}, SHA-256 ${createHash('sha256').update(retained.bytes).digest('hex')}`);
        stage = 'transfer both blocks to B and pin the logged CID';
        await connect(b, a);
        for (const item of [retained, control]) {
            await expectMiss(b, item.cid);
            await check(b, item);
        }
        await output(b, 'pin', 'add', cid);
        console.log('B → A: verified both messages, pinned only the logged one on B');

        stage = 'stop A and restart B with both blocks';
        await manage('stop', 'a', 'b');
        assert.equal((await inspect(a.container)).State.Running, false);
        const replica = await up('b');
        assert.ok(replica.peer === b.peer && replica.since !== b.since);
        for (const item of [retained, control]) await check(replica, item, true);
        stage = 'collect only the unpinned control and verify the surviving pin offline';
        const removed = await output(replica, 'repo', 'gc', '--quiet');
        assert.ok(removed.split('\n').includes(control.cid), new FixtureFailure('GC must remove the unpinned control'));
        assert.equal(await output(replica, 'pin', 'ls', '--type=recursive', '--quiet', cid), cid);
        await expectMiss(replica, control.cid);
        await check(replica, retained, true);
        console.log('A offline, B restarted: GC removed the control, pinned bytes verified offline');

        stage = 'confirm cold misses on C with B connected';
        const c = await up('c');
        assert.ok(c.peer !== a.peer && c.peer !== b.peer);
        await connect(c, replica);
        await expectMiss(c, cid);
        await expectMiss(c, control.cid);
        // A timeout alone is inconclusive. GC and B's offline miss above establish removal.
        stage = 'confirm C cannot read the collected control';
        await expectMiss(c, control.cid, true);
        await expectMiss(c, control.cid);
        await onlyPeer(c, replica);
        stage = 'retrieve and authenticate the logged bytes from B';
        await check(c, retained);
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
