import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).parents[1] / 'scripts/operator-shortcuts/oya-ipfs-check.sh'
RELAY = '/ip4/147.75.1.2/tcp/4001/p2p/R/p2p-circuit/p2p/X'


class OyaIpfsCheckTest(unittest.TestCase):
    def run_check(self, addresses, docker_status=0):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'bin').mkdir()
            (root / 'addresses').write_text(''.join(f'{a}\n' for a in addresses))
            docker = root / 'bin/docker'
            docker.write_text(f'#!/bin/bash\ncat "{root}/addresses"\nexit {docker_status}\n')
            docker.chmod(0o755)
            (root / 'compose.env').write_text('export OYA_HTTP_PORT=8787\n')
            env = {**os.environ, 'PATH': f'{root}/bin:{os.environ["PATH"]}', 'OYA_ENV': str(root / 'compose.env')}
            return subprocess.run(['bash', str(SCRIPT)], env=env, capture_output=True, text=True, timeout=30)

    def test_relay_and_private_only_passes(self):
        result = self.run_check([RELAY, '/ip4/192.168.1.5/tcp/4001/p2p/X'])
        self.assertEqual(result.returncode, 0)

    def test_empty_output_is_inconclusive(self):
        result = self.run_check([])
        self.assertEqual(result.returncode, 2)
        self.assertIn('Inconclusive', result.stdout)

    def test_docker_failure_is_inconclusive_not_a_public_address(self):
        # Exit 1 is reserved for "a public address was seen". A daemon we cannot read is "can't tell".
        result = self.run_check([], docker_status=1)
        self.assertEqual(result.returncode, 2)
        self.assertIn('Inconclusive: could not read Kubo addresses', result.stderr)

    def test_relay_with_dns_name_is_inconclusive(self):
        result = self.run_check([RELAY, '/dns4/home.example/tcp/4001/p2p/X'])
        self.assertEqual(result.returncode, 2)
        self.assertIn('unclassified: /dns4/home.example', result.stdout)

    def test_public_ip_fails_even_with_unknown_entries(self):
        result = self.run_check(['/dns4/home.example/tcp/4001/p2p/X', '/ip4/8.8.8.8/tcp/4001/p2p/X'])
        self.assertEqual(result.returncode, 1)
        self.assertIn('public: /ip4/8.8.8.8', result.stdout)


if __name__ == '__main__':
    unittest.main()
