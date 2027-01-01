"""Run with Python 3.9+. Set OYA_MIGRATION_DOCKER=1 for two disposable offline daemons."""
import base64
import hashlib
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/migrate-publications.py'
spec = importlib.util.spec_from_file_location('migration', SCRIPT)
assert spec and spec.loader
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


def block(data):
    return 'b' + base64.b32encode(bytes.fromhex('01551220') + hashlib.sha256(data).digest()).decode().rstrip('=').lower()


class Transfer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.stage = Path(tmp.name)
        self.data = {block(data): data for data in (b'first message', b'x' * 131072)}
        self.inventory = self.stage / 'approved.txt'
        self.inventory.write_text(''.join(cid + '\n' for cid in self.data))
        self.inventory.chmod(0o600)
        self.digest = hashlib.sha256(self.inventory.read_bytes()).hexdigest()
        self.home, self.hosted = '1' * 64, '2' * 64
        self.pins = {}

    def rpc(self, container, *args, data=None):
        if args[0] == 'id':
            return b'home' if container == self.home else b'hosted'
        if args[:2] == ('block', 'get'):
            return (self.data if container == self.home else self.pins)[args[-1]]
        self.assertEqual(container, self.hosted)
        if args[0] == 'pin':
            return (args[-1] + ' recursive').encode()
        self.assertEqual(args, ('block', 'put', '--cid-codec=raw', '--pin'))
        self.pins[block(data)] = data
        return block(data).encode()

    def step(self, action, **overrides):
        args = dict(stage=self.stage, digest=self.digest, container=self.home if action == 'export' else self.hosted,
                    home='home', hosted='hosted')
        with patch.object(migration, 'kubo', self.rpc):
            return migration.migrate(action, **{**args, **overrides})

    def test_check_is_read_only_and_repeated_imports_preserve_the_same_bytes(self):
        self.step('export')
        self.step('export')
        self.step('check')
        self.assertFalse(self.pins)
        self.step('import')
        self.step('import')
        self.assertEqual(self.data, self.pins)
        self.pins[next(iter(self.data))] = b'damaged'
        with self.assertRaisesRegex(migration.Stop, r'Hosted verification stopped at approved\.txt line 1\. Block differs'):
            self.step('verify')

    def test_a_bad_final_file_or_wrong_identity_stops_before_the_first_pin(self):
        self.step('export')
        for change in (dict(hosted='other'), dict(container=self.home), dict(hosted='home'), dict(digest='0' * 64)):
            with self.assertRaises(migration.Stop):
                self.step('import', **change)
        last = self.stage / list(self.data)[-1]
        last.write_bytes(b'damaged')
        with self.assertRaisesRegex(migration.Stop, r'Staged block check stopped at approved\.txt line 2\. Block differs'):
            self.step('import')
        last.unlink()
        for action in ('check', 'import'):
            with self.assertRaises(migration.Stop) as failure:
                self.step(action)
            self.assertEqual(str(failure.exception),
                             'Staged block check stopped at approved.txt line 2. Cannot read the staged block.')
        self.assertFalse(self.pins)

    def test_only_reviewed_private_regular_files_can_be_transferred(self):
        self.step('export')
        self.inventory.chmod(0o644)
        with self.assertRaises(migration.Stop):
            self.step('check')
        self.inventory.chmod(0o600)
        extra = self.stage / 'extra'
        extra.touch()
        with self.assertRaises(migration.Stop):
            self.step('import')
        extra.unlink()
        first = self.stage / next(iter(self.data))
        first.unlink()
        first.symlink_to(self.inventory)
        with self.assertRaisesRegex(migration.Stop, 'Cannot read the staged block'):
            self.step('import')
        self.assertFalse(self.pins)

    def test_export_identifies_the_line_without_printing_the_failed_command(self):
        rpc = self.rpc
        last = list(self.data)[-1]

        def fail_read(container, *args, **kwargs):
            if args[-1] == last:
                raise subprocess.CalledProcessError(1, ['docker', 'exec', container, *args])
            return rpc(container, *args, **kwargs)

        with patch.object(self, 'rpc', fail_read), self.assertRaises(migration.Stop) as failure:
            self.step('export')
        message = str(failure.exception)
        self.assertIn('Export stopped at approved.txt line 2.', message)
        self.assertNotIn(self.home, message)
        self.assertNotIn(last, message)
        self.assertEqual(self.step('export'), 2)

    def test_resume_rechecks_pins_after_an_interrupted_import(self):
        self.step('export')
        rpc = self.rpc

        def interrupt(container, *args, **kwargs):
            if args[:2] == ('block', 'put') and self.pins:
                raise TimeoutError()
            return rpc(container, *args, **kwargs)

        with patch.object(self, 'rpc', interrupt), self.assertRaises(migration.Stop) as failure:
            self.step('import')
        self.assertIn('Hosted import stopped at approved.txt line 2.', str(failure.exception))
        self.assertEqual(len(self.pins), 1)
        self.step('import')
        self.assertEqual(self.step('verify'), 2)

    @unittest.skipUnless(os.getenv('OYA_MIGRATION_DOCKER') == '1', 'optional Docker rehearsal')
    def test_offline_handoff_from_v070_survives_source_shutdown_and_hosted_gc(self):
        def docker(*args):
            return subprocess.check_output(['docker', *args], timeout=60).decode().strip()

        def start(image):
            container = docker('run', '--network=none', '--pull=never', '-d', '--entrypoint=sh', image, '-ec',
                               'if [ ! -f /data/ipfs/config ]; then ipfs init --empty-repo; fi; exec ipfs daemon --offline')
            self.addCleanup(docker, 'rm', '-fv', container)
            return container

        def ready(container):
            for _ in range(60):
                if 'Daemon is ready' in docker('logs', container):
                    return migration.kubo(container, 'id', '-f=<id>').decode().strip()
                time.sleep(0.5)
            self.fail('Kubo did not start')

        source = start('ipfs/kubo:v0.43.0@sha256:63f5502f7a01b82a675e45bae81b2f5dfa90248ec4a86cd0a58c218347e1f2d2')
        target = start(next(line.split('image: ')[1].strip() for line in (ROOT / 'inbox/compose.yaml').read_text().splitlines()
                            if 'image: ipfs/kubo:' in line))
        home, hosted = ready(source), ready(target)
        for data in [*self.data.values(), b'unapproved']:
            cid = migration.kubo(source, 'block', 'put', '--cid-codec=raw', '--pin', data=data)
            self.assertEqual(cid.strip().decode(), block(data))

        def step(action):
            container = source if action == 'export' else target
            subprocess.run(['python3', '-B', str(SCRIPT), action, '--stage', str(self.stage), '--sha256', self.digest,
                            '--container', container, '--home-peer', home, '--hosted-peer', hosted], check=True, timeout=120)

        step('export')
        docker('stop', source)
        step('check')
        step('import')
        docker('restart', target)
        for _ in range(60):
            if docker('logs', target).count('Daemon is ready') >= 2:
                break
            time.sleep(0.5)
        migration.kubo(target, 'repo', 'gc')
        step('verify')
        with self.assertRaises(subprocess.CalledProcessError):
            migration.kubo(target, 'block', 'get', block(b'unapproved'))


if __name__ == '__main__':
    unittest.main()
