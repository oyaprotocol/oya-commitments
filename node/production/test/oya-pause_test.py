import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

SCRIPT = Path(__file__).parents[1] / 'scripts/operator-shortcuts/oya-pause.sh'


class OyaPauseTest(unittest.TestCase):
    def test_resume_stops_at_the_deadline_when_health_stalls(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'bin').mkdir()
            # A health probe that accepts the connection and then uses its whole timeout.
            curl = root / 'bin/curl'
            curl.write_text('#!/bin/bash\n'
                            'while [ $# -gt 0 ]; do [ "$1" = --max-time ] && t="$2"; shift; done\n'
                            'sleep "$t"; exit 28\n')
            docker = root / 'bin/docker'
            docker.write_text('#!/bin/bash\nexit 0\n')
            for tool in (curl, docker):
                tool.chmod(0o755)
            (root / 'compose.env').write_text('export OYA_HTTP_PORT=8787\n')
            env = {**os.environ, 'PATH': f'{root}/bin:{os.environ["PATH"]}',
                   'OYA_ENV': str(root / 'compose.env'), 'OYA_RESUME_WAIT': '7'}
            started = time.monotonic()
            result = subprocess.run(['bash', str(SCRIPT), 'resume'], env=env,
                                    capture_output=True, text=True, timeout=60)
            elapsed = time.monotonic() - started
        self.assertEqual(result.returncode, 1)
        self.assertIn('not healthy after 7 seconds', result.stdout)
        self.assertLess(elapsed, 9)


if __name__ == '__main__':
    unittest.main()
