import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

const registrationType = 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1';

async function makeFixture(rootDir, fixtureName, metadata) {
    const agentDir = path.join(rootDir, fixtureName);
    await mkdir(agentDir, { recursive: true });
    await writeFile(
        path.join(agentDir, 'agent.js'),
        [
            'export function getSystemPrompt({ commitmentText }) {',
            '  return `Prompt: ${commitmentText}`;',
            '}',
            '',
        ].join('\n'),
        'utf8'
    );
    await writeFile(path.join(agentDir, 'commitment.txt'), 'Fixture commitment.\n', 'utf8');
    if (metadata) {
        const agentJson = { name: 'Fixture Agent', ...metadata };
        await writeFile(path.join(agentDir, 'agent.json'), JSON.stringify(agentJson));
    }
    return path.join(agentDir, 'agent.js');
}

function runValidate(agentModulePath) {
    return spawnSync(
        process.execPath,
        ['agent/scripts/validate-agent.mjs', `--module=${agentModulePath}`],
        {
            cwd: repoRoot,
            encoding: 'utf8',
            env: process.env,
        }
    );
}

async function run() {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'validate-agent-'));

    try {
        await writeFile(path.join(tempRoot, 'package.json'), JSON.stringify({ type: 'module' }));
        for (const commitmentType of ['standard', 'freeform']) {
            const valid = await makeFixture(tempRoot, commitmentType, { type: registrationType, commitmentType });
            const result = runValidate(valid);
            assert.equal(result.status, 0, result.stderr);
            assert.ok(result.stdout.includes(`commitmentType: ${commitmentType}`));
        }

        for (const type of [undefined, 'standard']) {
            const invalid = await makeFixture(tempRoot, `type-${type}`, { type, commitmentType: 'standard' });
            const result = runValidate(invalid);
            assert.equal(result.status, 1, `Expected type ${type} to fail`);
            assert.match(result.stderr, /agent\.json type/);
            assert.ok(result.stderr.includes(registrationType));
        }

        const invalidModulePath = await makeFixture(tempRoot, 'invalid-agent', {
            type: registrationType,
            commitmentType: 'legacy',
        });
        const invalidResult = runValidate(invalidModulePath);
        assert.notEqual(invalidResult.status, 0);
        assert.match(
            invalidResult.stderr,
            /agent\.json commitmentType must be "standard" or "freeform"/
        );

        const noMetadataModulePath = await makeFixture(tempRoot, 'no-metadata-agent');
        const noMetadataResult = runValidate(noMetadataModulePath);
        assert.notEqual(noMetadataResult.status, 0);
        assert.match(noMetadataResult.stderr, /agent\.json is missing/);

        const malformedModule = await makeFixture(tempRoot, 'malformed-metadata');
        const metadataPath = path.join(path.dirname(malformedModule), 'agent.json');
        await writeFile(metadataPath, 'draft-note');
        const malformed = runValidate(malformedModule);
        assert.equal(malformed.status, 1);
        assert.match(malformed.stderr, /agent\.json contains invalid JSON/);
        assert.doesNotMatch(malformed.stderr, /draft-note/);

        await writeFile(metadataPath, '{"n":1,}');
        const trailingComma = runValidate(malformedModule);
        assert.equal(trailingComma.status, 1);
        assert.match(trailingComma.stderr, /agent\.json contains invalid JSON at position 7\b/);

        const blankPromptModule = await makeFixture(tempRoot, 'blank-prompt', {
            type: registrationType,
            commitmentType: 'standard',
        });
        await writeFile(blankPromptModule, 'export const getSystemPrompt = () => " \\t\\n";');
        const blankPromptResult = runValidate(blankPromptModule);
        assert.equal(blankPromptResult.status, 1, blankPromptResult.stdout);
        assert.match(blankPromptResult.stderr, /getSystemPrompt\(\) must return a non-blank string/);

        console.log('ok');
    } finally {
        await rm(tempRoot, { recursive: true, force: true });
    }
}

run().catch(async (error) => {
    try {
        if (error?.path) {
            const raw = await readFile(error.path, 'utf8');
            console.error(raw);
        }
    } catch {}
    console.error(error);
    process.exit(1);
});
