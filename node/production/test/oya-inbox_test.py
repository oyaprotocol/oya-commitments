import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).parents[1] / 'scripts/operator-shortcuts/oya-inbox.sh'
ALLOWED = '0x' + '2' * 40
STRANGER = '0x' + 'a' * 40


class OyaInboxTest(unittest.TestCase):
    def run_status(self, code=200, body='{"status":"ready","role":"inbox","target":"my-node"}',
                   logs='', logs_fail=False, config=None, since=None):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'bin').mkdir()
            (root / 'body').write_text(body)
            (root / 'logs').write_text(logs)
            (root / 'inbox.json').write_text(json.dumps(config if config is not None else
                                                       {'target': 'my-node', 'allowedSigners': [ALLOWED.upper().replace('0X', '0x')]}))
            curl = root / 'bin/curl'
            curl.write_text('#!/bin/bash\n'
                            'out=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && { out="$2"; shift; }; shift; done\n'
                            f'cp "{root}/body" "$out"; printf {code}\n')
            docker = root / 'bin/docker'
            docker.write_text('#!/bin/bash\n' + ('exit 1\n' if logs_fail else f'cat "{root}/logs"\n'))
            for tool in (curl, docker):
                tool.chmod(0o755)
            (root / 'compose.env').write_text(f'export OYA_INBOX_DIR={root}\nexport OYA_INBOX_PORT=8788\n')
            env = {**os.environ, 'PATH': f'{root}/bin:{os.environ["PATH"]}', 'OYA_ENV': str(root / 'compose.env')}
            if since is not None:
                env['OYA_INBOX_SINCE'] = since
            return subprocess.run(['bash', str(SCRIPT)], env=env, capture_output=True, text=True, timeout=30)

    def test_healthy_inbox_lists_allowed_senders_and_turned_away(self):
        logs = '\n'.join([
            '{"event":"inbox_listening","target":"my-node","port":8788}',
            json.dumps({'event': 'job_rejected', 'code': 'invalid_signed_job', 'reason': 'sender_not_allowed', 'sender': STRANGER}),
            json.dumps({'event': 'job_rejected', 'code': 'invalid_signed_job', 'reason': 'sender_not_allowed', 'sender': STRANGER}),
            json.dumps({'event': 'job_rejected', 'code': 'invalid_signed_job', 'reason': 'unverified_sender', 'sender': None}),
            'not json at all',
        ])
        result = self.run_status(logs=logs)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('✅ Inbox is healthy. Target: my-node.', result.stdout)
        self.assertIn(f'  {ALLOWED}', result.stdout)
        self.assertIn('3 message(s), 1 known sender(s)', result.stdout)
        self.assertIn(f'{STRANGER}: 2 (not on the allowed list)', result.stdout)
        self.assertIn('Unverified senders: 1', result.stdout)

    def test_no_rejections_says_none(self):
        result = self.run_status()
        self.assertEqual(result.returncode, 0)
        self.assertIn('Turned away (last 336 hours): none logged.', result.stdout)

    def test_unhealthy_or_silent_inbox_exits_1(self):
        for code, body in ((503, '{"error":"inbox_unavailable"}'), (200, 'oops'), (0, '')):
            with self.subTest(code=code):
                result = self.run_status(code=f'{code:03d}', body=body)
                self.assertEqual(result.returncode, 1)
                self.assertIn('❌', result.stdout)
                self.assertIn('Allowed senders (1):', result.stdout)

    def test_unreadable_logs_are_reported_without_failing(self):
        result = self.run_status(logs_fail=True)
        self.assertEqual(result.returncode, 0)
        self.assertIn('unknown, the inbox log could not be read', result.stdout)

    def test_logged_values_that_are_not_addresses_are_never_printed(self):
        logs = json.dumps({'event': 'job_rejected', 'reason': 'sender_not_allowed', 'sender': '\x1b[31mevil'})
        result = self.run_status(logs=logs)
        self.assertNotIn('evil', result.stdout)
        self.assertIn('Unverified senders: 1', result.stdout)

    def test_bad_settings_exit_2(self):
        self.assertEqual(self.run_status(config=[]).returncode, 2)
        self.assertEqual(self.run_status(since='1d; rm -rf /').returncode, 2)


if __name__ == '__main__':
    unittest.main()
