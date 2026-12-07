import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { repoRoot } from './lib/cli-runtime.mjs';
import { getHarnessSessionPaths } from './lib/testnet-harness-session.mjs';

const harnessDir = path.join(repoRoot, 'agent/.state/harness');
await mkdir(harnessDir, { recursive: true });
const moduleDir = await mkdtemp(path.join(harnessDir, 'test-down-'));
const agentRef = path.basename(moduleDir);
const profile = 'local-mock';
const { sessionDir, files } = getHarnessSessionPaths({ repoRootPath: repoRoot, agentRef, profile });
const exec = promisify(execFile);
async function down() {
    const args = ['agent/scripts/testnet-harness.mjs', 'down', `--module=${agentRef}`, `--profile=${profile}`];
    const { stdout } = await exec(process.execPath, args, { cwd: repoRoot });
    return JSON.parse(stdout);
}

try {
    assert.equal((await down()).alreadyStopped, true);
    await assert.rejects(stat(sessionDir), { code: 'ENOENT' });

    await mkdir(sessionDir);
    await down();
    assert.deepEqual(JSON.parse(await readFile(files.pids, 'utf8')), {});
    for (const damaged of ['{', '[]', '"x"', 'null', 'false', '0']) {
        await writeFile(files.pids, damaged);
        await assert.rejects(down(), { code: 1 });
        assert.equal(await readFile(files.pids, 'utf8'), damaged);
    }

    const agent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    try {
        await once(agent, 'spawn');
        const exited = once(agent, 'exit');
        await writeFile(files.pids, JSON.stringify({ agent: { pid: agent.pid }, other: 'keep' }));
        await writeFile(files.deployment, '{');
        assert.equal((await down()).agentStopped, true);
        const [, signal] = await exited;
        assert.ok(signal, 'down should stop the recorded process');
        assert.deepEqual(JSON.parse(await readFile(files.pids, 'utf8')), { other: 'keep' });
        assert.equal(await readFile(files.deployment, 'utf8'), '{');
    } finally {
        if (agent.exitCode === null && agent.signalCode === null) agent.kill();
    }
} finally {
    await rm(moduleDir, { recursive: true, force: true });
}
console.log('ok');
