import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { getAddress } from 'ethers';
import { isMyceliumNode } from '../public-settings.mjs';

function address(value) {
    const result = getAddress(value).toLowerCase();
    if (/^0x0{40}$/.test(result)) throw new Error('Zero registry address.');
    return result;
}

export async function readBounded(file, limit, { privateFile = false } = {}) {
    // Validate the opened descriptor without waiting for a special file at open time.
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | (privateFile ? constants.O_NOFOLLOW : 0));
    try {
        const info = await handle.stat();
        if (!info.isFile()) throw new Error('Expected regular file.');
        if (privateFile && (info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o777) !== 0o600)) {
            throw new Error('Expected an owned mode-0600 file.');
        }
        const buffer = Buffer.alloc(limit + 1);
        let size = 0;
        while (size < buffer.length) {
            const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
            if (!bytesRead) break;
            size += bytesRead;
        }
        if (size > limit) throw new Error('File exceeds limit.');
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size));
    } finally { await handle.close(); }
}
export function parsePeers(input) {
    if (input === undefined) return undefined;
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(key => key !== 'registryFile') ||
        typeof input.registryFile !== 'string' || !input.registryFile.trim() || input.registryFile.length > 4096) throw new Error('Invalid peers settings.');
    return Object.freeze({ registryFile: input.registryFile });
}
export function publicationSigners(allowedSigners, peers) {
    return [...new Set([...allowedSigners.map(value => value.toLowerCase()), ...(peers?.members ?? [])])];
}
export async function loadPeers(config, configFile) {
    if (!config.peers) return undefined;
    const records = JSON.parse(await readBounded(resolve(dirname(resolve(configFile)), config.peers.registryFile), 1048576));
    if (!Array.isArray(records) || records.length > 1000) throw new Error('Invalid peer registry.');
    const members = records.map(record => {
        if (!record || !['nodeAddress', 'url'].every(key => typeof record[key] === 'string' && record[key].length > 0 && record[key].length <= 4096)) throw new Error('Invalid peer record.');
        isMyceliumNode(record);
        return address(record.nodeAddress);
    });
    return Object.freeze({ ...config.peers, members: Object.freeze([...new Set(members)]) });
}
