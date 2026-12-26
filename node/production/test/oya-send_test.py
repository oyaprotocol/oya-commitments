import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

SCRIPT = Path(__file__).parents[1] / 'scripts/operator-shortcuts/oya-send.sh'


class OyaSendTest(unittest.TestCase):
    def run_send(self, submit_status, status_output, status_command=None):
        # status_command replaces the default stub line for `status` (which prints status_output).
        status_line = status_command or f'printf %s {status_output!r}; exit 0'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'bin').mkdir()
            local = root / 'local'
            local.mkdir(mode=0o700)
            (local / 'agent-key').write_text('fixture-key\n')
            docker = root / 'bin/docker'
            docker.write_text('#!/bin/bash\n'
                              'case " $* " in\n'
                              '  *" prepare "*) exit 0 ;;\n'
                              f'  *" submit "*) exit {submit_status} ;;\n'
                              f'  *" status "*) {status_line} ;;\n'
                              'esac\n')
            docker.chmod(0o755)
            (root / 'compose.env').write_text(
                f'export OYA_LOCAL_DIR={local}\nexport OYA_NODE_PLATFORM=linux/amd64\n'
                'export OYA_CONTAINER_USER=1000:1000\nexport OYA_NODE_IMAGE=example/node\n')
            env = {**os.environ, 'PATH': f'{root}/bin:{os.environ["PATH"]}', 'OYA_ENV': str(root / 'compose.env'),
                   'OYA_INBOX_URL': 'https://inbox.example', 'OYA_TARGET': 'fixture', 'OYA_SEND_WAIT': '2'}
            result = subprocess.run(['bash', str(SCRIPT), 'hello'], input='YES\n', env=env,
                                    capture_output=True, text=True, timeout=60)
            self.assertEqual(list(local.glob('.send-*')), [])
            return result

    def test_lost_submit_and_no_status_is_unconfirmed(self):
        result = self.run_send(1, '')
        self.assertEqual(result.returncode, 3)
        self.assertIn('Submission unconfirmed', result.stdout)
        self.assertIn('Signed job saved:', result.stdout)
        self.assertIn('same signed file', result.stdout)
        self.assertNotIn('Submitted.', result.stdout)

    def test_stalled_status_check_stops_at_the_deadline(self):
        # A status call that hangs far past the 2-second limit must not keep the operator waiting.
        started = time.monotonic()
        result = self.run_send(0, '', status_command='exec sleep 30')
        elapsed = time.monotonic() - started
        self.assertEqual(result.returncode, 3)
        self.assertIn('Publication not confirmed', result.stdout)
        self.assertIn('same signed file', result.stdout)
        self.assertLess(elapsed, 8)

    def test_logged_status_exits_zero(self):
        result = self.run_send(0, '{"status": "logged"}')
        self.assertEqual(result.returncode, 0)
        self.assertIn('Published', result.stdout)


if __name__ == '__main__':
    unittest.main()
