import datetime
import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).parents[1] / 'scripts/operator-shortcuts/oya-check.sh'


def iso(seconds_ago):
    moment = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=seconds_ago)
    return moment.strftime('%Y-%m-%dT%H:%M:%S.000Z')


class OyaCheckTest(unittest.TestCase):
    def run_check(self, code, body):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'bin').mkdir()
            (root / 'body').write_text(body)
            curl = root / 'bin/curl'
            curl.write_text('#!/bin/bash\n'
                            'out=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && { out="$2"; shift; }; shift; done\n'
                            f'cp "{root}/body" "$out"; printf {code}\n')
            curl.chmod(0o755)
            (root / 'compose.env').write_text('export OYA_HTTP_PORT=8787\n')
            env = {**os.environ, 'PATH': f'{root}/bin:{os.environ["PATH"]}', 'OYA_ENV': str(root / 'compose.env')}
            return subprocess.run(['bash', str(SCRIPT)], env=env, capture_output=True, text=True, timeout=30)

    def test_unhealthy_status_with_recent_poll_fails(self):
        result = self.run_check(503, f'{{"status":"retrying","lastPollAt":"{iso(5)}","completed":1}}')
        self.assertEqual(result.returncode, 1)
        self.assertIn('State: retrying', result.stdout)

    def test_long_processing_with_old_poll_passes(self):
        result = self.run_check(200, f'{{"status":"processing","lastPollAt":"{iso(150)}","completed":1}}')
        self.assertEqual(result.returncode, 0)
        age = re.search(r'Last inbox check: (\d+) seconds ago', result.stdout)
        self.assertIsNotNone(age)
        self.assertTrue(145 <= int(age.group(1)) <= 160, result.stdout)
        self.assertIn('State: processing', result.stdout)

    def test_malformed_replies_give_one_line_without_traceback(self):
        for code, body, expected in ((200, 'null', 0), (200, '{"status":"idle","lastPollAt":"x"}', 0), (503, 'oops', 1)):
            with self.subTest(body=body):
                result = self.run_check(code, body)
                self.assertEqual(result.returncode, expected)
                self.assertEqual(len(result.stdout.strip().splitlines()), 1)
                self.assertNotIn('Traceback', result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
