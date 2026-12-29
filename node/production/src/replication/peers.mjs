import { BlockList } from 'node:net';
import timers from 'node:timers/promises';
import { multiaddr } from '@multiformats/multiaddr';
import { base58btc } from 'multiformats/bases/base58';
import { decode } from 'multiformats/hashes/digest';
import { evidenceEndpoint, evidenceJson, evidenceLimit, readEvidenceBytes } from '../ledger-evidence.mjs';
import { peerDestination } from '../peers/send.mjs';
import { isMyceliumNode, publicAddress } from '../public-settings.mjs';

// Exclude multicast and the IANA special-purpose registries, including their
// anycast exceptions. Limit IPv6 to native global unicast (2000::/3).
const special = new BlockList();
for (const prefix of [
    '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
    '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24', '192.52.193.0/24', '192.88.99.0/24',
    '192.168.0.0/16', '192.175.48.0/24', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24',
    '224.0.0.0/3', '2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3fff::/20',
]) {
    const [address, bits] = prefix.split('/');
    special.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4');
}

function checkRoute(value) {
    if (typeof value !== 'string' || value.length > 96) throw new Error();
    const address = multiaddr(value);
    const [ip, port, quic, extra] = address.getComponents();
    const tcp = port?.name === 'tcp' && !quic;
    const udp = port?.name === 'udp' && quic?.name === 'quic-v1';
    if (extra || !(tcp || udp) || !/^[1-9]\d{0,4}$/.test(port.value) || Number(port.value) > 65535) throw new Error();
    if (ip.name !== 'ip4' && !(ip.name === 'ip6' && /^[23][0-9a-f]{3}:/.test(ip.value))) throw new Error();
    if (multiaddr(address.bytes).toString() !== value ||
        special.check(ip.value, ip.name === 'ip4' ? 'ipv4' : 'ipv6')) throw new Error();
}

// One spelling per identity. Kubo prints bare base58 multihashes in the RPC.
function checkPeerId(id) {
    if (typeof id !== 'string' || id.length > 64) throw new Error();
    const bytes = base58btc.decode('z' + id);
    const hash = decode(bytes);
    if (bytes.length !== hash.size + 2 || base58btc.encode(bytes) !== 'z' + id) throw new Error();
    if (hash.code === 0x12 && hash.size === 32) return id;
    // Inline libp2p PublicKey: Ed25519 or compressed secp256k1.
    const [tag, type, data, length, first] = hash.digest;
    if (hash.code === 0 && tag === 8 && data === 18 && hash.size === length + 4 &&
        (type === 1 && length === 32 || type === 2 && length === 33 && [2, 3].includes(first))) return id;
    throw new Error();
}

function selection(directory, peerNodes, localPeerId) {
    if (!Array.isArray(directory) || directory.length > 1000 || !Array.isArray(peerNodes)) throw new Error();
    checkPeerId(localPeerId);
    const nodes = new Map(), ids = new Set(), routes = new Set();
    for (const record of directory) {
        const { nodeAddress } = peerDestination(record);
        isMyceliumNode(record);
        if (nodes.has(nodeAddress)) throw new Error();
        const { kubo } = record;
        if (Object.hasOwn(record, 'kubo')) {
            const { peerId, addrs } = kubo;
            if (Object.keys(kubo).length !== 2 || ids.has(checkPeerId(peerId)) ||
                !Array.isArray(addrs) || !addrs.length || addrs.length > 4) throw new Error();
            ids.add(peerId);
            for (const route of addrs) {
                checkRoute(route);
                if (routes.has(route)) throw new Error();
                routes.add(route);
            }
        }
        nodes.set(nodeAddress, kubo);
    }
    if (peerNodes.length > nodes.size) throw new Error();
    const selected = peerNodes.map(publicAddress);
    if (new Set(selected).size !== selected.length) throw new Error();
    const desired = new Map();
    for (const node of selected) {
        const entry = nodes.get(node);
        if (!entry) throw new Error();
        const { peerId, addrs } = entry;
        if (peerId === localPeerId) continue;
        const args = new URLSearchParams();
        for (const route of addrs) args.append('arg', `${route}/p2p/${peerId}`);
        desired.set(peerId, `swarm/peering/add?${args}`);
    }
    return { publishers: [...nodes.keys()].sort(), desired };
}

// Build once from the reviewed directory and the operator's explicit selection.
// Pin the local identity across daemon restarts. Never report addresses or RPC errors.
export function createPeering({ directory, peerNodes, localPeerId, evidence }, { fetchImpl } = {}) {
    let publishers, desired, endpoint, timeout;
    try {
        ({ publishers, desired } = selection(directory, peerNodes, localPeerId));
        endpoint = evidenceEndpoint(evidence.ipfsUrl, evidence.ipfsAuthorization, true);
        const url = new URL(endpoint.url);
        if (!['127.0.0.1', '[::1]'].includes(url.hostname) || endpoint.url !== url.origin) throw new Error();
        timeout = evidenceLimit(evidence.requestTimeoutMs, 10000, 30000);
    } catch {
        throw new Error('Check the replication directory, selected peer nodes, local peer ID and loopback Kubo settings.');
    }

    async function reconcile(signal = new AbortController().signal) {
        const count = desired.size;
        if (!count) return { desired: 0, peered: 0, connected: 0, status: 'disabled' };
        const rpc = async path => evidenceJson(await readEvidenceBytes(endpoint, `/api/v0/${path}`,
            undefined, signal, timeout, { fetchImpl }));
        const listed = async () => new Set((await rpc('swarm/peering/ls')).Peers.map(peer => checkPeerId(peer.ID)));
        const matched = ids => [...desired.keys()].filter(id => ids.has(id)).length;
        const samePeer = async () => checkPeerId((await rpc('id')).ID) === localPeerId;
        const connections = async () => {
            const { Peers } = await rpc('swarm/peers');
            // Kubo returns null for an empty swarm, [] for an empty peering list.
            return Peers === null ? 0 : matched(new Set(Peers.map(peer => checkPeerId(peer.Peer))));
        };
        const unavailable = { desired: count, peered: null, connected: null, status: 'unavailable' };
        const mismatch = { ...unavailable, status: 'identity_mismatch' };
        try {
            if (!await samePeer()) return mismatch;
            const current = await listed();
            const missing = [...desired].filter(([id]) => !current.has(id));
            for (const [, request] of missing) {
                signal.throwIfAborted();
                // A different Kubo can take over the same endpoint between requests.
                if (!await samePeer()) return mismatch;
                // An add can land even if we lose its reply. Check membership below.
                await rpc(request).catch(() => {});
            }
            const peered = matched(missing.length ? await listed() : current);
            const connected = await connections().catch(() => null);
            if (!await samePeer()) return mismatch;
            if (connected === null) return { ...unavailable, peered };
            return { desired: count, peered, connected,
                status: peered === count && connected === count ? 'connected' : 'degraded' };
        } catch {
            signal.throwIfAborted();
            return unavailable;
        }
    }

    async function* watch(signal) {
        while (!signal.aborted) {
            const next = performance.now() + 60000;
            yield await reconcile(signal);
            if (!signal.aborted) await timers.setTimeout(Math.max(1, next - performance.now()), undefined, { signal });
        }
    }
    return { publishers, reconcile, watch };
}
