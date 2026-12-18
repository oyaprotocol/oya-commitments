import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { updateAgentMetadata } from './update-agent-metadata.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

async function run() {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'update-agent-metadata-'));
    const agentDir = path.join(tempRoot, 'fixture-agent');
    const agentJsonPath = path.join(agentDir, 'agent.json');

    try {
        await mkdir(agentDir, { recursive: true });
        await writeFile(
            agentJsonPath,
            JSON.stringify(
                {
                    name: 'Fixture Agent',
                    endpoints: [],
                    registrations: [],
                },
                null,
                2
            ),
            'utf8'
        );

        const result = spawnSync(
            process.execPath,
            [
                'agent/scripts/update-agent-metadata.mjs',
                `--agent=${agentDir}`,
                '--agent-id=1',
                '--agent-wallet=0x1111111111111111111111111111111111111111',
                '--agent-registry=0x8004A818BFB912233c491871b3d84c89A494BD9e',
            ],
            {
                cwd: repoRoot,
                encoding: 'utf8',
                env: process.env,
            }
        );
        assert.equal(result.status, 0, result.stderr);

        const updated = JSON.parse(await readFile(agentJsonPath, 'utf8'));
        assert.equal(updated.endpoints[0].endpoint, 'eip155:11155111:0x1111111111111111111111111111111111111111');
        assert.equal(
            updated.registrations[0].agentRegistry,
            'eip155:11155111:0x8004a818bfb912233c491871b3d84c89a494bd9e'
        );
        assert.equal(updated.registrations[0].agentId, '1');

        const update = (...flags) => updateAgentMetadata(
            [`--agent=${agentDir}`, ...flags],
            { AGENT_ID: '1', AGENT_WALLET: '0x1111111111111111111111111111111111111111' }
        );
        await update();
        assert.deepEqual(JSON.parse(await readFile(agentJsonPath, 'utf8')), updated);

        const polygon = 'eip155:137:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432';
        updated.registrations.push({ agentId: '9', agentRegistry: polygon });
        await writeFile(agentJsonPath, JSON.stringify(updated));
        await update('--chain-id=137');
        const polygonMetadata = await readFile(agentJsonPath, 'utf8');
        assert.deepEqual(JSON.parse(polygonMetadata).registrations, [
            updated.registrations[0], { agentId: '1', agentRegistry: polygon },
        ]);
        await assert.rejects(update('--chain-id=31337'), /No IdentityRegistry configured/);
        assert.equal(await readFile(agentJsonPath, 'utf8'), polygonMetadata);
        console.log('ok');
    } finally {
        await rm(tempRoot, { recursive: true, force: true });
    }
}

run().catch((error) => {
    console.error(error);
    process.exit(1);
});
