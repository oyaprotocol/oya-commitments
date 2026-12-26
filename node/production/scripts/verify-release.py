#!/usr/bin/env python3
"""Check the latest public Oya node release against the intended tag and commit."""

import argparse
import importlib.util
import json
from pathlib import Path
import re
import sys
import tempfile


# Load the same checks operators run, from this checkout, never from the download.
spec = importlib.util.spec_from_file_location('upgrade_node', Path(__file__).resolve().with_name('upgrade-node.py'))
upgrade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upgrade)


def verify(tag, commit, notes_file=None, *, exact_notes_file=None):
    platform = 'linux/amd64'
    with tempfile.TemporaryDirectory(prefix='oya-verify-release-') as directory:
        release = upgrade.release_assets(tag, Path(directory))
        upgrade.require(release['commit'] == commit, 'Published release differs from the expected commit.')
        bundle = Path(release['bundle'])
        files = {path.relative_to(bundle).as_posix() for path in bundle.rglob('*') if path.is_file()}
        upgrade.require(files == upgrade.PUBLIC_FILES, 'Bundle file list differs from the release checklist.')
        config = upgrade.registry_identity(release, platform)

    latest = json.loads(upgrade.fetch('https://api.github.com/repos/' + upgrade.REPOSITORY + '/releases/latest',
                                      upgrade.MAX_FILE))
    upgrade.require(latest.get('tag_name') == tag, 'GitHub latest does not point to the expected release.')
    body = latest['body'].replace('\r\n', '\n').strip()
    upgrade.require(body and not body.startswith('Preview only'), 'Latest release notes are empty or marked as a preview.')
    expected_path = exact_notes_file or notes_file
    if expected_path is not None:
        expected = upgrade.regular(expected_path).decode('utf-8').replace('\r\n', '\n').strip()
        if exact_notes_file is not None:
            upgrade.require(expected == body, 'Published text differs from the complete release notes.')
        else:
            upgrade.require(expected and f'\n{expected}\n' in f'\n{body}\n', 'Expected release notes are missing or changed.')

    return {'latest': tag, 'sha': commit, 'image': release['image'], 'platform': platform,
            'config': config, 'archive_sha256': release['archive_sha256'], 'bundle_files': len(files),
            'url': upgrade.SOURCE + '/releases/tag/' + tag}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--release', required=True, help='Expected stable tag (node-vMAJOR.MINOR.PATCH)')
    parser.add_argument('--commit', required=True, help='Expected full Git commit SHA')
    notes = parser.add_mutually_exclusive_group()
    notes.add_argument('--notes-file', type=Path, help='Check a block of highlights from a UTF-8 file')
    notes.add_argument('--exact-notes-file', type=Path, help='Match the complete published notes to a UTF-8 file')
    args = parser.parse_args(argv)
    if not re.fullmatch(upgrade.TAG, args.release) or not re.fullmatch(r'[0-9a-f]{40}', args.commit):
        parser.error('Expected node-vMAJOR.MINOR.PATCH and a full lowercase Git commit SHA.')
    try:
        result = verify(args.release, args.commit, args.notes_file, exact_notes_file=args.exact_notes_file)
    except upgrade.UpgradeError as error:
        print(error, file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        print('Cannot read verification inputs or public release data.', file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    sys.exit(main())
