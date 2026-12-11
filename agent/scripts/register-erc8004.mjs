import { readFile, writeFile } from 'node:fs/promises';
import { decodeEventLog, getAddress } from 'viem';
import { createValidatedReadWriteRuntime } from '../src/lib/chain-runtime.js';
import {
    getArgValue,
    isDirectScriptExecution,
    loadScriptEnv,
    normalizeAgentName,
    repoRoot,
    resolveConfiguredChainIdForScript,
    resolveAgentDirectory,
    resolveAgentRef,
} from './lib/cli-runtime.mjs';
import { resolveIdentityRegistry } from './lib/identity-registry.mjs';

loadScriptEnv();

function formatCaip10(chainId, address) {
    return `eip155:${chainId}:${address.toLowerCase()}`;
}

const identityRegistryAbi = [
    {
        type: 'function',
        name: 'register',
        inputs: [{ name: 'agentURI', type: 'string' }],
        outputs: [{ name: 'agentId', type: 'uint256' }],
        stateMutability: 'nonpayable',
    },
    {
        type: 'event',
        name: 'Registered',
        inputs: [
            { indexed: true, name: 'agentId', type: 'uint256' },
            { indexed: false, name: 'agentURI', type: 'string' },
            { indexed: true, name: 'owner', type: 'address' },
        ],
        anonymous: false,
    },
];

async function main({
    argv = process.argv,
    env = process.env,
    repoRootPath = repoRoot,
    readFileFn = readFile,
    writeFileFn = writeFile,
    createValidatedReadWriteRuntimeFn = createValidatedReadWriteRuntime,
    resolveConfiguredChainIdForScriptFn = resolveConfiguredChainIdForScript,
} = {}) {
    const agentRef =
        getArgValue('--agent=', argv) ??
        resolveAgentRef({ argv, env, flag: '--agent=' });
    const agentName = normalizeAgentName(agentRef);
    const agentJsonPath = `${resolveAgentDirectory(agentRef, {
        repoRootPath,
    })}/agent.json`;

    const agentUriArg = getArgValue('--agent-uri=', argv);
    const agentOrg = env.AGENT_ORG ?? 'oyaprotocol';
    const agentRepo = env.AGENT_REPO ?? 'oya-commitments';
    const agentBranch = env.AGENT_BRANCH;
    const agentUriBase =
        env.AGENT_URI_BASE ??
        (agentBranch
            ? `https://raw.githubusercontent.com/${agentOrg}/${agentRepo}/${agentBranch}/agent-library/agents`
            : null);
    const agentUri =
        agentUriArg ??
        env.AGENT_URI ??
        (agentUriBase ? `${agentUriBase}/${agentName}/agent.json` : null);
    if (!agentUri) {
        throw new Error('Missing agent URI. Pass --agent-uri=<uri> or set AGENT_URI, AGENT_URI_BASE, or AGENT_BRANCH.');
    }

    const rpcUrl = env.RPC_URL;
    if (!rpcUrl) {
        throw new Error('Missing RPC_URL.');
    }

    const { publicClient, account, walletClient, chainId: runtimeChainId } =
        await createValidatedReadWriteRuntimeFn({
            rpcUrl,
            publicClientLabel: 'Registration rpcUrl',
            signerClientLabel: 'Registration signer',
        });

    const explicitChainIdRaw = getArgValue('--chain-id=', argv);
    const explicitChainId =
        explicitChainIdRaw === null ? undefined : Number(explicitChainIdRaw);
    if (
        explicitChainIdRaw !== null &&
        (!Number.isInteger(explicitChainId) || explicitChainId < 1)
    ) {
        throw new Error('--chain-id must be an integer.');
    }
    const chainId =
        (await resolveConfiguredChainIdForScriptFn(agentRef, {
            repoRootPath,
            env,
            argv,
            explicitChainId: explicitChainId ?? runtimeChainId,
        })) ??
        explicitChainId ??
        runtimeChainId;
    if (chainId !== runtimeChainId) {
        throw new Error(
            `Resolved chainId ${chainId} does not match RPC_URL chainId ${runtimeChainId}.`
        );
    }
    const registry = resolveIdentityRegistry(chainId, argv, env);

    const txHash = await walletClient.writeContract({
        address: getAddress(registry),
        abi: identityRegistryAbi,
        functionName: 'register',
        args: [agentUri],
    });

    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    let agentId;
    for (const log of receipt.logs) {
        try {
            const decoded = decodeEventLog({
                abi: identityRegistryAbi,
                data: log.data,
                topics: log.topics,
            });
            if (decoded.eventName === 'Registered') {
                agentId = decoded.args.agentId;
                break;
            }
        } catch (error) {
            // ignore unrelated logs
        }
    }

    if (agentId === undefined) {
        throw new Error('Failed to parse Registered event for agentId.');
    }

    const wallet = getArgValue('--agent-wallet=', argv) ?? env.AGENT_WALLET ?? account.address;
    const registryEndpoint = formatCaip10(chainId, registry).toLowerCase();
    const walletEndpoint = formatCaip10(chainId, wallet);

    const raw = await readFileFn(agentJsonPath, 'utf8');
    const json = JSON.parse(raw);
    json.endpoints = Array.isArray(json.endpoints) ? json.endpoints : [];
    const existingEndpoint = json.endpoints.find((item) => item?.name === 'agentWallet');
    if (existingEndpoint) {
        existingEndpoint.endpoint = walletEndpoint;
    } else {
        json.endpoints.push({ name: 'agentWallet', endpoint: walletEndpoint });
    }

    const agentIdValue = String(agentId);
    json.registrations = Array.isArray(json.registrations) ? json.registrations : [];
    const normalizedRegistrations = [];
    let updated = false;
    for (const entry of json.registrations) {
        if (!entry?.agentRegistry) continue;
        const normalizedRegistry = String(entry.agentRegistry).toLowerCase();
        if (normalizedRegistry === registryEndpoint) {
            if (!updated) {
                normalizedRegistrations.push({
                    agentId: agentIdValue,
                    agentRegistry: registryEndpoint,
                });
                updated = true;
            }
            continue;
        }
        normalizedRegistrations.push({
            ...entry,
            agentRegistry: normalizedRegistry,
        });
    }
    if (!updated) {
        normalizedRegistrations.push({
            agentId: agentIdValue,
            agentRegistry: registryEndpoint,
        });
    }
    json.registrations = normalizedRegistrations;

    await writeFileFn(agentJsonPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');

    console.log('[agent] Registered:', {
        agentId: agentIdValue,
        agentRegistry: registryEndpoint,
        agentURI: agentUri,
        txHash,
    });
    console.log('[agent] Updated metadata:', agentJsonPath);
}

if (isDirectScriptExecution(import.meta.url)) {
    main().catch((error) => {
        console.error('[agent] registration failed:', error.message ?? error);
        process.exit(1);
    });
}

export { main };
export { inferRegistryNetworkFromChainId } from './lib/identity-registry.mjs';
