import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('worker', Path(__file__).parents[1] / 'scripts/keychain-worker.py')
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
TOKEN = 'fixture_' + 'a' * 40
NODE_KEY = '0x' + 'b' * 64


class KeychainWorkerTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        self.secret = self.directory / '.keychain-runtime/worker.json'
        self.env = {'OYA_LOCAL_DIR': str(self.directory), 'COMPOSE_FILE': '/example/worker.yaml',
                    'COMPOSE_PROJECT_NAME': 'fixture'}
        self.calls = []

    def execute(self, command, **options):
        self.calls.append((command, options))
        self.assertNotIn(TOKEN, ' '.join(command))
        self.assertNotIn(TOKEN, json.dumps(options.get('env', {})))
        if command[0] == '/usr/bin/security':
            return TOKEN
        if command[:3] == ['docker', 'compose', 'up']:
            self.assertEqual(self.secret.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(self.secret.read_text()), {'workerToken': TOKEN})
            self.assertEqual(options['env']['OYA_WORKER_SECRET_FILE'], str(self.secret))
            self.assertTrue(options['env']['COMPOSE_FILE'].endswith('compose.keychain-worker.yaml'))
        return ''

    def test_store_uses_stdin_without_default_trust_or_overwrite(self):
        with patch.object(worker, 'execute', self.execute):
            worker.store('operator', 'worker-token', io.StringIO(json.dumps({'workerToken': TOKEN})))
        command, options = self.calls[0]
        self.assertEqual(command, ['/usr/bin/security', '-i'])
        self.assertIn('-T ""', options['input'])
        self.assertNotIn('-U', options['input'])
        self.assertIn(TOKEN, options['input'])

    def test_start_materializes_only_for_startup_and_reclaims_stale_file(self):
        self.secret.parent.mkdir(mode=0o700)
        self.secret.write_text('stale credential from an interrupted startup')
        with patch.object(worker, 'execute', self.execute):
            worker.operate('start', 'operator', 'worker-token', self.env)
        self.assertFalse(self.secret.exists())
        self.assertTrue(any(command[:3] == ['docker', 'compose', 'rm'] for command, _ in self.calls))

    def test_failed_start_cleans_credential_and_stops_worker(self):
        def failing(command, **options):
            result = self.execute(command, **options)
            if command[:3] == ['docker', 'compose', 'up']:
                raise worker.OperationError('fixture startup failure')
            return result
        with patch.object(worker, 'execute', failing), self.assertRaises(worker.OperationError):
            worker.operate('start', 'operator', 'worker-token', self.env)
        self.assertFalse(self.secret.exists())
        self.assertEqual(self.calls[-1][0], ['docker', 'compose', 'rm', '--force', 'node'])

    def test_denied_keychain_access_leaves_no_plaintext(self):
        def denied(command, **options):
            if command[0] == '/usr/bin/security':
                raise worker.OperationError('fixture denied')
            return self.execute(command, **options)
        with patch.object(worker, 'execute', denied), self.assertRaises(worker.OperationError):
            worker.operate('start', 'operator', 'worker-token', self.env)
        self.assertFalse(self.secret.exists())

    def test_docker_unavailable_does_not_read_keychain(self):
        with patch.object(worker, 'execute', side_effect=worker.OperationError('offline')) as execute:
            with self.assertRaises(worker.OperationError):
                worker.operate('start', 'operator', 'worker-token', self.env)
        self.assertEqual(execute.call_count, 1)
        self.assertEqual(execute.call_args.args[0][0], 'docker')
        self.assertFalse(self.secret.exists())

    def test_stop_never_reads_keychain_and_removes_stale_credential(self):
        self.secret.parent.mkdir(mode=0o700)
        self.secret.write_text('stale')
        with patch.object(worker, 'execute', self.execute):
            worker.operate('stop', 'operator', 'worker-token', self.env)
        self.assertFalse(self.secret.exists())
        self.assertTrue(all(command[0] == 'docker' for command, _ in self.calls))

    def test_running_worker_does_not_read_keychain_or_restart(self):
        def running(command, **options):
            if command[:3] == ['docker', 'compose', 'ps']:
                return 'fixture-container'
            if command[:2] == ['docker', 'inspect']:
                return '{"running":true,"restart":"no"}'
            return self.execute(command, **options)
        with patch.object(worker, 'execute', running):
            worker.operate('start', 'operator', 'worker-token', self.env)
        self.assertEqual(len(self.calls), 1)  # Only configuration validation.
        self.assertFalse(self.secret.exists())

    def test_concurrent_operation_fails_without_reading_credentials(self):
        self.secret.parent.mkdir(mode=0o700)
        with open(self.secret.parent / 'lock', 'w') as lock:
            worker.fcntl.flock(lock, worker.fcntl.LOCK_EX | worker.fcntl.LOCK_NB)
            with patch.object(worker, 'execute') as execute, self.assertRaises(worker.OperationError):
                worker.operate('start', 'operator', 'worker-token', self.env)
            execute.assert_not_called()

    def test_permissions_and_symlinks_fail_closed(self):
        self.directory.chmod(0o755)
        with self.assertRaises(worker.OperationError):
            worker.operate('start', 'operator', 'worker-token', self.env)
        self.directory.chmod(0o700)
        self.secret.parent.symlink_to(self.directory, target_is_directory=True)
        with self.assertRaises(worker.OperationError):
            worker.operate('start', 'operator', 'worker-token', self.env)

    def node_key_execute(self, command, **options):
        self.calls.append((command, options))
        joined = ' '.join(command) + json.dumps(options.get('env', {}))
        self.assertNotIn(TOKEN, joined)
        self.assertNotIn(NODE_KEY, joined)
        node_secret = self.directory / '.keychain-runtime/node.env'
        if command[0] == '/usr/bin/security':
            return NODE_KEY if command[command.index('-s') + 1] == 'node-key' else TOKEN
        if command[:3] == ['docker', 'compose', 'up']:
            self.assertEqual(node_secret.stat().st_mode & 0o777, 0o600)
            self.assertEqual(node_secret.read_text(), f'OYA_NODE_PRIVATE_KEY={NODE_KEY}\n')
            self.assertEqual(options['env']['OYA_NODE_SECRET_FILE'], str(node_secret))
            self.assertTrue(self.secret.exists())
        return ''

    def test_store_node_key_accepts_only_the_node_key_entry(self):
        with patch.object(worker, 'execute', self.execute):
            worker.store_node_key('operator', 'node-key', io.StringIO(f'# node\nOYA_NODE_PRIVATE_KEY={NODE_KEY}\n'))
        command, options = self.calls[0]
        self.assertEqual(command, ['/usr/bin/security', '-i'])
        self.assertIn('-T ""', options['input'])
        self.assertIn(NODE_KEY, options['input'])
        for text in [f'OYA_NODE_PRIVATE_KEY={NODE_KEY}\nOYA_RPC_AUTHORIZATION=secret\n',
                     'OYA_NODE_PRIVATE_KEY=0x1234\n', '',
                     f'OYA_NODE_PRIVATE_KEY={NODE_KEY}\n#{"x" * 4100}\nOYA_RPC_AUTHORIZATION=secret\n']:
            with patch.object(worker, 'execute') as execute, self.assertRaises(worker.OperationError):
                worker.store_node_key('operator', 'node-key', io.StringIO(text))
            execute.assert_not_called()

    def test_start_with_node_key_materializes_both_files_only_for_startup(self):
        with patch.object(worker, 'execute', self.node_key_execute):
            worker.operate('start', 'operator', 'worker-token', self.env, 'node-key')
        self.assertFalse(self.secret.exists())
        self.assertFalse((self.directory / '.keychain-runtime/node.env').exists())
        self.assertTrue(any(command[:3] == ['docker', 'compose', 'up'] for command, _ in self.calls))

    def test_invalid_node_key_leaves_no_plaintext_and_does_not_start(self):
        def invalid(command, **options):
            if command[0] == '/usr/bin/security' and command[command.index('-s') + 1] == 'node-key':
                return 'not-a-key'
            return self.node_key_execute(command, **options)
        with patch.object(worker, 'execute', invalid), self.assertRaises(worker.OperationError):
            worker.operate('start', 'operator', 'worker-token', self.env, 'node-key')
        self.assertFalse(self.secret.exists())
        self.assertFalse((self.directory / '.keychain-runtime/node.env').exists())
        self.assertFalse(any(command[:3] == ['docker', 'compose', 'up'] for command, _ in self.calls))

    def test_stop_with_node_key_removes_stale_node_secret_without_keychain(self):
        node_secret = self.directory / '.keychain-runtime/node.env'
        node_secret.parent.mkdir(mode=0o700)
        node_secret.write_text('stale')
        with patch.object(worker, 'execute', self.node_key_execute):
            worker.operate('stop', 'operator', 'worker-token', self.env, 'node-key')
        self.assertFalse(node_secret.exists())
        self.assertTrue(all(command[0] == 'docker' for command, _ in self.calls))

    def test_running_worker_start_removes_stale_node_secret_without_keychain(self):
        node_secret = self.directory / '.keychain-runtime/node.env'
        node_secret.parent.mkdir(mode=0o700)
        node_secret.write_text('stale')
        def running(command, **options):
            if command[:3] == ['docker', 'compose', 'ps']:
                return 'fixture-container'
            if command[:2] == ['docker', 'inspect']:
                return '{"running":true,"restart":"no"}'
            return self.node_key_execute(command, **options)
        with patch.object(worker, 'execute', running):
            worker.operate('start', 'operator', 'worker-token', self.env, 'node-key')
        self.assertFalse(node_secret.exists())
        self.assertFalse(any(command[0] == '/usr/bin/security' for command, _ in self.calls))

    def test_secret_in_failed_subprocess_output_is_not_reported(self):
        result = type('Result', (), {'returncode': 1, 'stdout': TOKEN, 'stderr': TOKEN})()
        with patch.object(worker.subprocess, 'run', return_value=result):
            with self.assertRaises(worker.OperationError) as caught:
                worker.execute(['/usr/bin/security', '-i'], input=TOKEN)
        self.assertNotIn(TOKEN, str(caught.exception))


if __name__ == '__main__':
    unittest.main()
