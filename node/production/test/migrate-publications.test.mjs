import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('historical publications reach only the selected store after a complete inventory check', () => {
    const script = fileURLToPath(new URL('./migrate-publications_test.py', import.meta.url));
    const result = spawnSync('python3', ['-B', script], { encoding: 'utf8', timeout: 180_000 });
    assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
});
