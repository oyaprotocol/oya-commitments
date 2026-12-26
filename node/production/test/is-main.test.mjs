import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isMain } from '../src/is-main.mjs';

test('the native main flag takes precedence over argv', async () => {
    assert.equal(await isMain({ main: false, filename: import.meta.filename }, import.meta.filename), false);
    assert.equal(await isMain({ main: true }, ''), true);
});

test('the fallback resolves symlinks and ignores missing entry points', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'oya-main-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const link = join(dir, 'node.mjs');
    const filename = fileURLToPath(new URL('../src/main.mjs', import.meta.url));
    await symlink(filename, link);
    assert.equal(await isMain({ filename }, link), true);
    assert.equal(await isMain({ filename: import.meta.filename }, link), false);
    assert.equal(await isMain({ filename }, join(dir, 'missing')), false);
    assert.equal(await isMain({ filename }, ''), false);

    const result = spawnSync(process.execPath, [link], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Node startup failed/);
});
