import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { evidenceJson, ledgerEvidenceSettings, readEvidenceBytes } from '../ledger-evidence.mjs';
import { readBounded } from '../peers/config.mjs';
import bundled from '../../peers/testnet-directory.json' with { type: 'json' };
import { createPeering } from './peers.mjs';
import { openReplicationStore } from './store.mjs';

const stop = new AbortController();
const { signal } = stop;
const fields = ['evidence', 'localPeerId', 'peerNodes', 'maxEvents', 'maxPinnedBytes', 'startBlock'];
const privateJson = async path => JSON.parse(await readBounded(path, 65536, { privateFile: true }));
const kuboFailure = new Error('Local Kubo check failed');
let failure = 'invalid_arguments';

async function readDirectory(config, settings) {
    const external = Object.hasOwn(settings, 'directorySha256');
    if (fields.some(key => !Object.hasOwn(settings, key)) ||
        Object.keys(settings).length !== fields.length + Number(external)) throw new Error();
    if (!external) return bundled;

    failure = 'invalid_directory';
    const file = join(dirname(resolve(config)), 'replica-directory.json');
    const text = await readBounded(file, 1048576, { privateFile: true });
    if (createHash('sha256').update(text).digest('hex') !== settings.directorySha256) throw new Error();
    return JSON.parse(text);
}

async function main(command, ...args) {
    const statusOnly = command === 'status';
    const checkOnly = command === 'check-directory';
    if (!['init', 'once', 'run', 'status', 'check-directory'].includes(command) ||
        args.length !== (statusOnly || checkOnly ? 1 : 2)) throw new Error();
    const state = resolve(args.at(-1));
    const path = join(state, 'replica-status.json');
    if (statusOnly) {
        failure = 'status_unavailable';
        const info = lstatSync(state);
        if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) throw new Error();
        const snapshot = await privateJson(path);
        if (!Number.isSafeInteger(snapshot.observedAt) || !snapshot.retention) throw new Error();
        const age = Date.now() - snapshot.observedAt;
        return { ...snapshot, stale: snapshot.running && (age < 0 || age >= 120_000) };
    }

    failure = 'invalid_settings';
    const settings = await privateJson(args[0]);
    const { evidence, localPeerId, startBlock, maxPinnedBytes, maxEvents } = settings;
    const { ipfs, requestTimeoutMs } = ledgerEvidenceSettings(evidence);
    const directory = await readDirectory(args[0], settings);
    const peering = createPeering({ ...settings, directory });
    const directorySha256 = settings.directorySha256 ?? null;
    if (checkOnly) return { directorySha256, publishers: peering.publishers.length, selected: settings.peerNodes.length };
    async function identify() {
        const reply = await readEvidenceBytes(ipfs, '/api/v0/id', undefined, signal, requestTimeoutMs)
            .then(evidenceJson).catch(error => {
                if (error.reason === 'deadline') signal.throwIfAborted();
            });
        if (reply?.ID !== localPeerId) throw kuboFailure;
    }

    // Disabled peering never queries Kubo. Check before any migration, then hold
    // the exclusive journal lock before the first dial, chain query or heartbeat.
    failure = 'check_local_kubo';
    await identify();
    signal.throwIfAborted();
    failure = 'check_journal_and_settings';
    const create = command === 'init' ? 'new-directory' : false;
    const store = openReplicationStore(state, { ...settings, publishers: peering.publishers }, { create });
    if (create) {
        store.close();
        return { initialized: true };
    }
    let peers = null, page = { status: 'starting' }, fault;
    function publish(running) {
        const { nextBlock, finalized, events } = store.progress();
        const snapshot = { running, directorySha256, error: fault ? failure : null, observedAt: Date.now(), peers,
            startBlock, finalized, scanned: nextBlock === startBlock ? null : nextBlock - 1,
            scan: page.status, reason: page.reason ?? null, events, maxEvents, maxPinnedBytes, retention: store.retentionStatus() };
        const temp = `${path}.${randomUUID()}`;
        writeFileSync(temp, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' });
        renameSync(temp, path);
        return snapshot;
    }
    function fail(error) {
        if (signal.aborted && (error === signal.reason || error.name === 'AbortError')) return;
        fault ??= error;
        stop.abort();
    }
    async function watch() {
        for await (const result of peering.watch(signal)) {
            peers = { ...result, observedAt: Date.now() };
            if (peers.status === 'identity_mismatch') throw kuboFailure;
            if (command === 'once') return;
        }
    }
    const heartbeat = setInterval(() => {
        try { publish(true); } catch (error) { fail(error); }
    }, 60_000);
    let watcher, result;
    failure = 'replica_stopped';
    try {
        publish(true);
        watcher = watch().catch(fail);
        if (command === 'once') await watcher;
        while (!signal.aborted) {
            page = { status: 'checking' };
            const next = await store.scan(signal);
            signal.throwIfAborted();
            page = next;
            if (page.status === 'paused' && !['event_limit', 'block_limit', 'discovery_failed',
                'finality_unavailable', 'block_unavailable'].includes(page.reason)) throw new Error();
            let busy = true;
            for (let i = 0; i < 32; i++) {
                const item = await store.processOne(signal);
                if (item.reason === 'identity_mismatch') throw kuboFailure;
                if (item.status === 'idle') { busy = false; break; }
            }
            if (command === 'once') break;
            publish(true);
            if (page.status !== 'more' && !busy) await wait(30_000, undefined, { signal });
            await identify();
        }
    } catch (error) { fail(error); }
    finally {
        clearInterval(heartbeat);
        stop.abort();
        await watcher;
        if (fault === kuboFailure) failure = 'check_local_kubo';
        try { result = publish(false); }
        finally { store.close(); }
    }
    if (fault) throw fault;
    return result;
}

process.on('SIGINT', () => stop.abort());
process.on('SIGTERM', () => stop.abort());
try { console.log(JSON.stringify(await main(...process.argv.slice(2)))); }
catch {
    console.error(JSON.stringify({ error: failure }));
    process.exitCode = 1;
}
