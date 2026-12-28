import { publishSignedMessage } from '@oyaprotocol/messages';
import { createTransactionPreparer, decodeLedgerEvent, encodeLedgerCall, ethGetTransactionReceipt,
    ethSendRawTransaction, ethWaitForTransactionReceipt, parseTransactionQuantity, requestEthereumJsonRpc } from '@oyaprotocol/ethereum';
import { hasBytecode } from '../bytecode.mjs';
import { executionIdentity, validateJob, validateTransaction } from './protocol.mjs';

export async function checkLedger(config, fetch = globalThis.fetch, signal) {
    const rpc = async (method, params = []) => (await requestEthereumJsonRpc({ config: config.rpc, fetch, method, params, signal })).result;
    if (BigInt(await rpc('eth_chainId')) !== BigInt(config.chainId) ||
        !hasBytecode(await rpc('eth_getCode', [config.ledgerContract, 'latest']))) throw new Error('Ledger configuration mismatch.');
}

export async function processWork({ work, config, target, allowedSigners, signer, save, refreshPublication = false,
    fetch = globalThis.fetch, signal, log = () => {} }) {
    const execution = executionIdentity(config, signer?.address);
    await validateJob(work.job, { target, execution, allowedSigners, maxTextBytes: config.maxTextBytes, checkExpiry: false });
    signal?.throwIfAborted();
    let { cid, transaction } = work.checkpoint;
    if (!cid) {
        const publication = await publishSignedMessage(work.job.message, { config: config.ipfs, fetch, signal });
        cid = publication.cid;
        await save({ cid });
        log({ event: 'ipfs_published', requestId: work.requestId, cid });
    } else if (!transaction && refreshPublication) {
        // An older checkpoint may exist only at home. Never gate signed recovery on another pin.
        await save({ cid });
    }
    if (config.mode === 'ipfs') return { status: 'published', cid };
    return logCheckpointedCid({ cid, transaction, config, signer, save, fetch, signal, log, requestId: work.requestId });
}

// Shared durable Ledger stage: persist exact signed bytes before any broadcast.
export async function logCheckpointedCid({ cid, transaction, config, signer, save,
    fetch = globalThis.fetch, signal, log = () => {}, requestId }) {
    const identity = executionIdentity(config, signer?.address);
    await checkLedger(config, fetch, signal);
    if (!transaction) {
        // A transaction checkpoint requires reconciliation indefinitely. Keep unfunded jobs
        // on the bounded retry path even when the provider would return a gas estimate.
        const { result } = await requestEthereumJsonRpc({ config: config.rpc, fetch, method: 'eth_getBalance',
            params: [identity.nodeAddress, 'pending'], signal });
        const balance = parseTransactionQuantity(result, 'eth_getBalance result');
        function insufficientFunds() {
            log({ event: 'ledger_unfunded', requestId, cid });
            throw new Error('Node has insufficient gas balance.');
        }
        if (balance === 0n) insufficientFunds();
        // Only the preparer knows the buffered gas limit and fee for this specific call.
        const checkedSigner = {
            address: signer.address,
            signTransaction(tx, operationSignal) {
                if (balance < tx.value + tx.gasLimit * tx.maxFeePerGas) insufficientFunds();
                return signer.signTransaction(tx, operationSignal);
            },
        };
        const prepare = createTransactionPreparer({ config: config.rpc, fetch, chainId: config.chainId,
            signer: checkedSigner, limits: config.limits });
        const prepared = await prepare({ to: config.ledgerContract, data: encodeLedgerCall(cid), value: 0n, signal });
        transaction = { rawTransaction: prepared.rawTransaction, transactionHash: prepared.transactionHash };
        // Only a durable, acknowledged checkpoint permits a subsequent broadcast.
        await save({ transaction });
    }
    validateTransaction(transaction, cid, identity, config.limits);
    const receiptOptions = { config: config.rpc, fetch, transactionHash: transaction.transactionHash, signal };
    let { receipt } = await ethGetTransactionReceipt(receiptOptions);
    if (!receipt) {
        signal?.throwIfAborted();
        try { await ethSendRawTransaction({ ...receiptOptions, rawTransaction: transaction.rawTransaction }); }
        catch {
            // Duplicate, timeout and nonce errors are not proof of failure. Reconcile the known hash.
            signal?.throwIfAborted();
        }
        log({ event: 'ledger_pending', requestId, cid, transactionHash: transaction.transactionHash });
        ({ receipt } = await ethWaitForTransactionReceipt({ ...receiptOptions,
            timeoutMs: config.receiptTimeoutMs, pollIntervalMs: config.pollIntervalMs }));
    }
    // Even a reverted receipt must describe this direct node-to-Ledger call.
    // An inconsistent RPC response cannot justify completing a durable job.
    if (receipt.from.toLowerCase() !== identity.nodeAddress ||
        receipt.to?.toLowerCase() !== identity.ledgerContract || receipt.contractAddress !== null) {
        throw new Error('Ledger receipt identity mismatch.');
    }
    if (receipt.status === 'reverted') return { status: 'failed', cid, transactionHash: transaction.transactionHash, error: 'transaction_reverted' };
    if (receipt.status !== 'success' || !receipt.logs.map(entry => decodeLedgerEvent(entry, config.ledgerContract)).some(event =>
        event && !event.removed && event.cid === cid && event.node.toLowerCase() === signer.address.toLowerCase())) {
        throw new Error('Ledger receipt could not be verified.');
    }
    return { status: 'logged', cid, transactionHash: transaction.transactionHash };
}
