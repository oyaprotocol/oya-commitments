// Write replica settings, serve synthetic Ledger replies and forward selected requests to local Kubo.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';

const { ledger, evidence, localPeerId, publishers, bytes, ip } = JSON.parse(process.argv[1]);
const [{ nodeAddress, kubo }] = publishers;
const directorySha256 = createHash('sha256').update(JSON.stringify(publishers)).digest('hex');
const config = { evidence, localPeerId, peerNodes: [nodeAddress], startBlock: 1, maxEvents: 1, directorySha256 };
const save = (name, data) => writeFileSync('/home/node/' + name, JSON.stringify(data), { mode: 0o600 });
save('replica-directory.json', publishers);
save('small', { ...config, maxPinnedBytes: bytes - 1 });
save('exact', { ...config, maxPinnedBytes: bytes });

const api = 'http://127.0.0.1:5001/api/v0/';
const post = route => fetch(api + route, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000) });
createServer(async (req, res) => {
    assert.equal(req.method, 'POST');
    if (req.url === '/rpc') {
        const { id, method } = await json(req);
        assert.ok(Object.hasOwn(ledger, method));
        console.log(method);
        return res.end(JSON.stringify({ jsonrpc: '2.0', id, result: ledger[method] }));
    }
    const url = new URL(req.url, api);
    const name = url.pathname.slice('/api/v0/'.length);
    assert.equal(url.pathname, '/api/v0/' + name);
    assert.ok(['id', 'repo/stat', 'cat', 'pin/add', 'pin/ls', 'block/get', 'swarm/peers',
        'swarm/peering/add', 'swarm/peering/ls'].includes(name));
    if (name.startsWith('pin/') || name === 'block/get') assert.equal(url.searchParams.get('offline'), 'true');
    console.log(name);
    if (name === 'swarm/peering/add') {
        // Replace only the selected fixture route. Never dial the example address.
        assert.deepEqual(url.searchParams.getAll('arg'), [kubo.addrs[0] + '/p2p/' + kubo.peerId]);
        url.searchParams.set('arg', '/ip4/' + ip + '/tcp/4001/p2p/' + kubo.peerId);
    }
    // An accepted peering request need not have a live connection yet.
    for (let i = 0; name === 'cat' && i < 120; i++) {
        const { Peers } = await (await post('swarm/peers')).json();
        if (Peers?.some(p => p.Peer === kubo.peerId)) break;
        await wait(100);
    }
    const reply = await post(name + url.search);
    res.writeHead(reply.status, { 'content-type': reply.headers.get('content-type') });
    res.end(Buffer.from(await reply.arrayBuffer()));
}).listen(9509, '127.0.0.1');
