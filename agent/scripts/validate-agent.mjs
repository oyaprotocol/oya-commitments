import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    getArgValue,
    loadScriptEnv,
    repoRoot,
    resolveAgentModulePath,
    resolveAgentRef,
} from './lib/cli-runtime.mjs';

loadScriptEnv();

const ERC8004_REGISTRATION_TYPE = 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1';
const VALID_COMMITMENT_TYPES = new Set(['standard', 'freeform']);

async function main() {
    const moduleArg = getArgValue('--module=');
    const agentRef = moduleArg ?? resolveAgentRef();
    const resolvedPath = resolveAgentModulePath(agentRef, { repoRootPath: repoRoot });

    const agentModule = await import(pathToFileURL(resolvedPath).href);
    const hasSystemPrompt = typeof agentModule.getSystemPrompt === 'function';
    const hasDeterministicToolCalls =
        typeof agentModule.getDeterministicToolCalls === 'function';
    if (!hasSystemPrompt && !hasDeterministicToolCalls) {
        throw new Error(
            'Agent module must export at least one decision entrypoint: getSystemPrompt() or getDeterministicToolCalls().'
        );
    }

    const commitmentPath = path.join(path.dirname(resolvedPath), 'commitment.txt');
    const commitmentText = (await readFile(commitmentPath, 'utf8')).trim();
    if (!commitmentText) {
        throw new Error('commitment.txt is missing or empty.');
    }

    const agentJsonPath = path.join(path.dirname(resolvedPath), 'agent.json');
    let agentJson;
    try {
        agentJson = JSON.parse(await readFile(agentJsonPath, 'utf8'));
    } catch (error) {
        if (error?.code === 'ENOENT') {
            throw new Error('agent.json is missing.');
        }
        if (error instanceof SyntaxError) {
            // JSON.parse can quote the input. Keep only the numeric location.
            const location = error.message.match(/ at position \d+(?: \(line \d+ column \d+\))?$/)?.[0] ?? '';
            throw new Error(`agent.json contains invalid JSON${location}.`);
        }
        throw error;
    }
    if (agentJson?.type !== ERC8004_REGISTRATION_TYPE) {
        throw new Error(`agent.json type must be "${ERC8004_REGISTRATION_TYPE}".`);
    }
    const { commitmentType } = agentJson;
    if (!VALID_COMMITMENT_TYPES.has(commitmentType)) {
        throw new Error('agent.json commitmentType must be "standard" or "freeform".');
    }

    if (hasSystemPrompt) {
        const prompt = agentModule.getSystemPrompt({
            proposeEnabled: true,
            disputeEnabled: true,
            commitmentText,
        });
        if (typeof prompt !== 'string' || !prompt.trim()) {
            throw new Error('getSystemPrompt() must return a non-blank string.');
        }
    }

    console.log('[agent] Agent module OK:', resolvedPath);
    console.log('[agent] commitment.txt length:', commitmentText.length);
    console.log('[agent] commitmentType:', commitmentType);
}

main().catch((error) => {
    console.error('[agent] validation failed:', error.message ?? error);
    process.exit(1);
});
