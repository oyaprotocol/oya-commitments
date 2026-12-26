import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('daemon tests report the checkout dependency when the installed fallback is absent', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'oya-agent-import-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const scripts = join(root, 'node', 'scripts');
    const command = 'test-message-publication-api.mjs';
    await mkdir(join(scripts, 'lib'), { recursive: true });
    for (const file of [command, 'lib/shared-agent-import.mjs']) {
        await copyFile(new URL(file, import.meta.url), join(scripts, file));
    }
    const run = () => execFileSync(process.execPath, [join(scripts, command)], { encoding: 'utf8', stdio: 'pipe' });
    assert.throws(run, { status: 1, stderr: /Cannot find package 'og-commitment-agent'/ });

    const local = join(root, 'agent', 'scripts');
    await mkdir(local, { recursive: true });
    await writeFile(join(local, command), "import './missing-local-helper.mjs';\n");
    assert.throws(run, { status: 1, stderr: /missing-local-helper\.mjs/ });

    const installed = join(root, 'node', 'node_modules', 'og-commitment-agent');
    await mkdir(join(installed, 'scripts'), { recursive: true });
    await writeFile(join(installed, 'package.json'), '{"name":"og-commitment-agent"}');
    const packagedEntry = join(installed, 'scripts', command);
    await writeFile(packagedEntry, "console.log('installed');\n");
    assert.equal(run(), 'installed\n');

    await writeFile(packagedEntry, "import './missing-installed-helper.mjs';\n");
    assert.throws(run, { status: 1, stderr: /missing-installed-helper\.mjs/ });
});
