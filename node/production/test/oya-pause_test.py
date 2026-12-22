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
            # It also records the --max-time it was given, so the test can check the cap itself.
            curl.write_text('#!/bin/bash\n'
                            'while [ $# -gt 0 ]; do [ "$1" = --max-time ] && t="$2"; shift; done\n'
                            f'echo "$t" >> "{root}/max-times"\n'
                            'sleep "$t"; exit 28\n')
            docker = root / 'bin/docker'
            docker.write_text('#!/bin/bash\nexit 0\n')
            for tool in (curl, docker):
                tool.chmod(0o755)
            (root / 'compose.env').write_text('export OYA_HTTP_PORT=8787\n')
            env = {**os.environ, 'PATH': f'{root}/bin:{os.environ["PATH"]}',
                   'OYA_ENV': str(root / 'compose.env'), 'OYA_RESUME_WAIT': '10'}
            started = time.monotonic()
            result = subprocess.run(['bash', str(SCRIPT), 'resume'], env=env,
                                    capture_output=True, text=True, timeout=60)
            elapsed = time.monotonic() - started
            max_times = [int(line) for line in (root / 'max-times').read_text().split()]
        self.assertEqual(result.returncode, 1)
        self.assertIn('not healthy after 10 seconds', result.stdout)
        # First probe gets the full 3 seconds. After a 5-second sleep only 2 seconds of the
        # 10-second budget are left, so the second probe must be capped to that.
        self.assertEqual(len(max_times), 2, max_times)
        self.assertEqual(max_times[0], 3)
        self.assertIn(max_times[1], (1, 2))
        self.assertLess(elapsed, 12)


if __name__ == '__main__':
    unittest.main()
