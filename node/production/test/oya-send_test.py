import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).parents[1] / 'scripts/operator-shortcuts/oya-send.sh'


class OyaSendTest(unittest.TestCase):
    def run_send(self, submit_status, status_output):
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
                              f'  *" status "*) printf %s {status_output!r}; exit 0 ;;\n'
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

    def test_logged_status_exits_zero(self):
        result = self.run_send(0, '{"status": "logged"}')
        self.assertEqual(result.returncode, 0)
        self.assertIn('Published', result.stdout)


if __name__ == '__main__':
    unittest.main()
