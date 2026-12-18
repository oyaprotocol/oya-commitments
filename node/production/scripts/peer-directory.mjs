import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isMyceliumNode, myceliumAddresses } from '../src/public-settings.mjs';

const registry = new URL('../peers/testnet-directory.json', import.meta.url);
const upstream = 'https://raw.githubusercontent.com/oyaprotocol/oya-commitments/main/node/production/peers/testnet-directory.json';

const maxDownloadBytes = 1024 * 1024;

function parseDirectory(text) {
    const nodes = JSON.parse(text);
    // Catch accidental file/response errors; repository review establishes trust.
    if (!Array.isArray(nodes) || !nodes.every(node => node &&
        ['nodeAddress', 'url'].every(key => typeof node[key] === 'string' && node[key].length > 0))) {
        throw new Error('Expected node records');
    }
    nodes.forEach(isMyceliumNode);
    // A refreshed snapshot of an older directory must not advertise queue names.
    return nodes.map(({ target, ...record }) => record);
}

async function readLocal(file = registry) {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
        if (!(await handle.stat()).isFile()) throw new Error('Expected a regular file');
        const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
        return parseDirectory(decoder.decode(await handle.readFile()));
    } finally { await handle.close(); }
}

// All callers read the same public URL. Share an active download, not a stale result.
let download;
export function fetchDirectory() {
    return download ??= readUpstream().finally(() => { download = undefined; });
}

async function readUpstream() {
    const response = await fetch(upstream, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Download failed');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxDownloadBytes) throw new Error('Registry exceeds 1 MiB');
        chunks.push(chunk);
    }
    return parseDirectory(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
}

if (process.argv[1] && import.meta.filename === await realpath(process.argv[1]).catch(() => null)) {
    const [command = 'list', ...args] = process.argv.slice(2);
    if (!((command === 'list' && args.length <= 1) || (['mycelium', 'fetch'].includes(command) && args.length === 0))) {
        console.error('Usage: peer-directory.mjs [list [FILE] | mycelium | fetch]');
        process.exitCode = 2;
    } else {
        try {
            const nodes = command === 'fetch' ? await fetchDirectory() : await readLocal(args[0]);
            console.log(JSON.stringify(command === 'mycelium' ? myceliumAddresses(nodes) : nodes, null, 2));
        } catch {
            console.error('Unable to load peer registry. Check the file or retry the upstream fetch.');
            process.exitCode = 1;
        }
    }
}
