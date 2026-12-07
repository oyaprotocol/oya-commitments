import { readFile, realpath, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
    getArgValue,
    loadScriptEnv,
    isDirectScriptExecution,
    repoRoot,
    resolveConfiguredChainIdForScript,
    resolveAgentDirectory,
    resolveAgentRef,
} from './lib/cli-runtime.mjs';
import { resolveIdentityRegistry } from './lib/identity-registry.mjs';

function formatCaip10(chainId, address) {
    const cleaned = address.toLowerCase();
    return `eip155:${chainId}:${cleaned}`;
}

export async function updateAgentMetadata(argv = process.argv, env = process.env) {
    const agentRef = resolveAgentRef({ argv, env, flag: '--agent=' });
    const agentJsonPath = path.join(
        resolveAgentDirectory(agentRef, { repoRootPath: repoRoot }),
        'agent.json'
    );

    const agentIdArg = getArgValue('--agent-id=', argv);
    const agentId = agentIdArg ?? env.AGENT_ID;
    if (!agentId) {
        throw new Error('Missing --agent-id or AGENT_ID.');
    }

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
        (await resolveConfiguredChainIdForScript(agentRef, {
            repoRootPath: repoRoot,
            argv, env,
            explicitChainId,
        })) ??
        explicitChainId ??
        11155111;
    const wallet = getArgValue('--agent-wallet=', argv) ?? env.AGENT_WALLET;
    if (!wallet) {
        throw new Error('Missing --agent-wallet or AGENT_WALLET.');
    }

    const registry = resolveIdentityRegistry(chainId, argv, env);

    const raw = await readFile(agentJsonPath, 'utf8');
    const json = JSON.parse(raw);

    json.endpoints = Array.isArray(json.endpoints) ? json.endpoints : [];
    const walletEndpoint = formatCaip10(chainId, wallet);
    const existingEndpoint = json.endpoints.find((item) => item?.name === 'agentWallet');
    if (existingEndpoint) {
        existingEndpoint.endpoint = walletEndpoint;
    } else {
        json.endpoints.push({ name: 'agentWallet', endpoint: walletEndpoint });
    }

    json.registrations = Array.isArray(json.registrations) ? json.registrations : [];
    const registryEndpoint = formatCaip10(chainId, registry).toLowerCase();
    const agentIdValue = String(agentId);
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

    await writeFile(agentJsonPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');

    console.log('[agent] Updated metadata:', agentJsonPath);
}

if (isDirectScriptExecution(import.meta.url) ||
    (process.argv[1] && await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url))) {
    loadScriptEnv();
    updateAgentMetadata().catch((error) => {
        console.error('[agent] update failed:', error.message ?? error);
        process.exit(1);
    });
}
