import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

const reasons = ['sender_not_allowed', 'invalid_job'];

// Mirrors the inbox's /v1/worker/rejections snapshot. Kept dependency-free for the standalone operator bundle.
export function validateRejections(value, target) {
    const fields = (object, names) => object && typeof object === 'object' && !Array.isArray(object) &&
        Object.keys(object).sort().join() === names.split(',').sort().join();
    const count = n => Number.isSafeInteger(n) && n >= 0;
    const date = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(s) && Number.isFinite(Date.parse(s));
    const fail = () => { throw new Error('Invalid rejections response.'); };
    if (!fields(value, 'target,since,total,unverified,otherSenders,senders') || value.target !== target ||
        !date(value.since) || ![value.total, value.unverified, value.otherSenders].every(count) ||
        !Array.isArray(value.senders) || value.senders.length > 50) fail();
    let sum = value.unverified + value.otherSenders;
    for (const entry of value.senders) {
        if (!fields(entry, 'sender,reason,count,lastAt') || typeof entry.sender !== 'string' ||
            !/^0x[0-9a-f]{40}$/.test(entry.sender) || !reasons.includes(entry.reason) ||
            !count(entry.count) || entry.count < 1 || !date(entry.lastAt)) fail();
        sum += entry.count;
    }
    if (sum !== value.total || new Set(value.senders.map(entry => entry.sender)).size !== value.senders.length) fail();
    return value;
}

function text(value) {
    return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// The worker token is private: require an owner-only regular file.
export async function readInboxToken(path) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const info = await file.stat();
        if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('Invalid token file.');
        const bytes = Buffer.alloc(131);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        const value = bytes.subarray(0, bytesRead).toString('utf8').trim();
        if (bytesRead > 130 || !/^[a-zA-Z0-9_-]{43,128}$/.test(value)) throw new Error('Invalid token file.');
        return value;
    } finally { await file.close(); }
}

function inboxOrigin(value) {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
        throw new Error('Invalid inbox URL.');
    }
    return url.origin;
}

// One short authenticated read. No redirects; the body is size-limited and validated.
export async function fetchTurnedAway({ url, tokenFile }, target, transport = globalThis.fetch) {
    const token = await readInboxToken(tokenFile);
    const response = await transport(`${inboxOrigin(url)}/v1/worker/rejections`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ target }) });
    if (!response.ok) throw new Error('Inbox refused the request.');
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > 65536) throw new Error('Response too large.');
    return validateRejections(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)), target);
}

const why = { sender_not_allowed: 'not on the allowed list', invalid_job: 'allowed, but the job was invalid or expired' };

// Input: allowed senders from the local node config, and either a validated
// rejections snapshot, 'off' (no token file in the profile) or 'unavailable'.
export function renderSenders(allowedSigners, turnedAway) {
    const allowed = allowedSigners.length
        ? `<ul>${allowedSigners.map(signer => `<li><code>${text(signer)}</code></li>`).join('')}</ul>`
        : '<p>None listed in the node config.</p>';
    let away;
    if (turnedAway === 'off') away = '<p>Not shown. Add <code>inboxTokenFile</code> to the operator profile to ask the inbox.</p>';
    else if (turnedAway === 'unavailable') away = '<p>Unavailable: the inbox could not be asked. Reload to retry.</p>';
    else if (!turnedAway.total) away = `<p>None since the inbox started (${text(turnedAway.since)}).</p>`;
    else {
        const rows = turnedAway.senders.map(entry => `<tr><td><code>${text(entry.sender)}</code></td><td>${text(entry.count)}</td>` +
            `<td>${text(why[entry.reason])}</td><td>${text(entry.lastAt)}</td></tr>`).join('');
        away = `<p>${text(turnedAway.total)} since the inbox started (${text(turnedAway.since)}).</p>` +
            (rows ? `<table><thead><tr><th>Sender</th><th>Count</th><th>Why</th><th>Last</th></tr></thead><tbody>${rows}</tbody></table>` : '') +
            (turnedAway.unverified ? `<p>Unverified senders: ${text(turnedAway.unverified)}.</p>` : '') +
            (turnedAway.otherSenders ? `<p>More senders not listed: ${text(turnedAway.otherSenders)}.</p>` : '');
    }
    return `<h2>Senders (private to this computer)</h2><h3>Allowed senders</h3>${allowed}<h3>Turned away</h3>${away}`;
}
