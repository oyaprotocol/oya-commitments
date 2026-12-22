import getpass
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).parents[1] / 'scripts/operator-shortcuts/end-agent-session.sh'
ACCOUNT = subprocess.run(['id', '-un'], capture_output=True, text=True).stdout.strip() or getpass.getuser()


class EndAgentSessionTest(unittest.TestCase):
    def run_cleanup(self, answer, running=False, login_items_fail=False, check=None, pgrep_status=None):
        # pgrep_status overrides the stub's exit code (0 found, 1 not found, 3 internal error).
        if pgrep_status is None:
            pgrep_status = 0 if running else 1
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        home, bin_dir = root / 'home', root / 'bin'
        app_data = home / 'Library/Application Support/Claude'
        app_data.mkdir(parents=True)
        (app_data / 'session').write_text('fixture')
        bin_dir.mkdir()
        stubs = {
            'uname': 'echo Darwin',
            'pkill': 'exit 0',
            'pgrep': f'exit {pgrep_status}',
            'sleep': 'exit 0',
            'osascript': ('case "$*" in *"login item"*) exit 1 ;; esac; exit 0' if login_items_fail
                          else 'case "$*" in *"login item"*) echo "" ;; esac; exit 0'),
        }
        for name, body in stubs.items():
            path = bin_dir / name
            path.write_text(f'#!/bin/bash\n{body}\n')
            path.chmod(0o755)
        env = {**os.environ, 'HOME': str(home), 'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
        env.pop('OYA_CHECK', None)
        if check is not None:
            env['OYA_CHECK'] = check(root)
        result = subprocess.run(['bash', str(SCRIPT)], input=f'{answer}\n', env=env,
                                capture_output=True, text=True, timeout=30)
        return result, app_data

    def test_wrong_account_name_deletes_nothing(self):
        result, app_data = self.run_cleanup('YES')
        self.assertEqual(result.returncode, 1)
        self.assertTrue(app_data.exists())

    def test_running_claude_deletes_nothing(self):
        result, app_data = self.run_cleanup(ACCOUNT, running=True)
        self.assertEqual(result.returncode, 1)
        self.assertTrue(app_data.exists())

    def test_failed_process_check_deletes_nothing(self):
        for status in (2, 3):
            with self.subTest(pgrep_status=status):
                result, app_data = self.run_cleanup(ACCOUNT, pgrep_status=status)
                self.assertEqual(result.returncode, 1)
                self.assertTrue((app_data / 'session').exists())
                self.assertIn('Could not verify that Claude stopped', result.stdout)
                self.assertIn('Nothing was deleted', result.stdout)
                self.assertNotIn('local app data removed', result.stdout)

    def test_success_reports_local_removal_and_failed_inspection(self):
        result, app_data = self.run_cleanup(ACCOUNT, login_items_fail=True)
        self.assertEqual(result.returncode, 0)
        self.assertFalse(app_data.exists())
        self.assertIn('local app data removed', result.stdout)
        self.assertIn('Could not inspect login items', result.stdout)
        self.assertNotIn('signed out', result.stdout)

    def test_non_executable_check_is_a_setup_error(self):
        def make(root):
            path = root / 'check'
            path.write_text('#!/bin/bash\nexit 0\n')
            return str(path)
        result, app_data = self.run_cleanup(ACCOUNT, check=make)
        self.assertEqual(result.returncode, 2)
        self.assertTrue(app_data.exists())

    def test_failing_check_status_is_returned(self):
        def make(root):
            path = root / 'check'
            path.write_text('#!/bin/bash\nexit 42\n')
            path.chmod(0o755)
            return str(path)
        result, _ = self.run_cleanup(ACCOUNT, check=make)
        self.assertEqual(result.returncode, 42)


if __name__ == '__main__':
    unittest.main()
