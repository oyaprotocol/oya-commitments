import { verifyMessage } from 'ethers';

const address = value => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);

// Describe a refused job for operator logs without echoing unverified input.
// The sender is reported only when the message signature proves that address.
export function describeRejection(job, allowedSigners = []) {
    const message = job && typeof job === 'object' && !Array.isArray(job) ? job.message : undefined;
    let sender = null;
    try {
        if (message && typeof message === 'object' && address(message.signer) &&
            typeof message.text === 'string' && typeof message.signature === 'string' && message.signature.length <= 200 &&
            verifyMessage(message.text, message.signature).toLowerCase() === message.signer.toLowerCase()) {
            sender = message.signer.toLowerCase();
        }
    } catch { sender = null; }
    if (!sender) return { reason: 'unverified_sender', sender: null };
    const allowed = allowedSigners.some(signer => typeof signer === 'string' && signer.toLowerCase() === sender);
    return { reason: allowed ? 'invalid_job' : 'sender_not_allowed', sender };
}
