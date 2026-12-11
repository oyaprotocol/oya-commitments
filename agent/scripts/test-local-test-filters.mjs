import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'local-test-filters-'));
try {
    const runner = join(dir, 'run-local-tests.mjs');
    await copyFile(new URL('./run-local-tests.mjs', import.meta.url), runner);
    await writeFile(join(dir, 'test-example.mjs'), 'console.log("fixture ran");\n');
    const run = (...args) => spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8' });

    const unfiltered = run();
    assert.equal(unfiltered.status, 0, unfiltered.stderr);
    assert.match(unfiltered.stdout, /fixture ran/);

    for (const option of ['--include=', '--exclude=']) {
        const result = run(option);
        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes(option), result.stderr);
        assert.doesNotMatch(result.stdout, /fixture ran/);
    }
} finally {
    await rm(dir, { recursive: true, force: true });
}
