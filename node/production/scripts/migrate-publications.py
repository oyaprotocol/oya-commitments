#!/usr/bin/env python3
"""Copy a reviewed list of raw Oya blocks between independent Kubo stores."""

import argparse
import base64
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile


MAX_BLOCK = 131072  # Largest Mycelium report, in bytes.
MAX_LIST = 16 * 1024 * 1024


class Stop(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Stop(message)


def read(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o600, 'Expected a private, owned, single-link file.')
        data = stream.read(limit + 1)
    require(0 < len(data) <= limit, 'Empty or oversized file.')
    return data


def inventory(stage, digest):
    info = stage.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
            'Use a dedicated mode-0700 transfer directory.')
    data = read(stage / 'approved.txt', MAX_LIST)
    require(hashlib.sha256(data).hexdigest() == digest, 'Inventory differs from the reviewed checksum.')
    require(data.removesuffix(b'\n').count(b'\n') < 250000, 'Split large inventories into reviewed batches.')
    cids = data.decode('ascii').removesuffix('\n').split('\n')
    require(cids and len(set(cids)) == len(cids), 'Expected unique approved CIDs.')
    for cid in cids:
        require(re.fullmatch(r'bafkrei[a-z2-7]{52}', cid), 'Expected one raw SHA-256 CID per line.')
    allowed = {'approved.txt', *cids}
    require(all(entry.name in allowed for entry in stage.iterdir()), 'Unexpected transfer file. Check the staging directory.')
    return cids


def check_block(cid, data):
    require(0 < len(data) <= MAX_BLOCK, 'Check the raw block size.')
    raw = b'\x01\x55\x12\x20' + hashlib.sha256(data).digest()
    require('b' + base64.b32encode(raw).decode().lower().rstrip('=') == cid, 'Block differs from the approved CID.')
    return data


def save(path, data):
    # Never replace an earlier export, even if another copy starts concurrently.
    with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
        tmp.write(data)
        tmp.flush()
        os.fsync(tmp.fileno())
        os.link(tmp.name, path)


def kubo(container, *args, data=b''):
    return subprocess.run(['docker', 'exec', '-i', container, 'ipfs', '--offline', *args], input=data,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60, check=True).stdout


def migrate(action, stage, digest, container, home, hosted=None):
    require(re.fullmatch('[0-9a-f]{64}', container), 'Expected the full running container ID.')
    require(action in ('export', 'check', 'import', 'verify'), 'Unknown transfer step.')
    source = action == 'export'
    require(source or (hosted and hosted != home), 'Confirm a separate hosted peer.')
    expected = home if source else hosted
    cids = inventory(stage, digest)

    def identify():
        peer = kubo(container, 'id', '-f=<id>').decode('ascii').strip()
        require(peer and peer == expected, 'Wrong Kubo peer. Check the installation record.')

    def staged(cid):
        try:
            data = read(stage / cid, MAX_BLOCK)
        except OSError:
            raise Stop('Cannot read the staged block.') from None
        return check_block(cid, data)

    def local(cid):
        return check_block(cid, kubo(container, 'block', 'get', '--', cid))

    def export_block(cid):
        data = local(cid)
        if not (stage / cid).exists():
            save(stage / cid, data)
        require(staged(cid) == data, 'Existing export differs from the home block.')

    def import_block(cid):
        data = staged(cid)
        identify()
        result = kubo(container, 'block', 'put', '--cid-codec=raw', '--pin', data=data)
        require(result.strip() == cid.encode(), 'Unexpected CID from hosted Kubo.')

    def verify_block(cid):
        pin = kubo(container, 'pin', 'ls', '--type=recursive', '--', cid)
        require(pin.strip() == (cid + ' recursive').encode(), 'Expected a hosted recursive pin.')
        require(local(cid) == staged(cid), 'Hosted block differs from the export.')

    def run_pass(phase, operation):
        for line, cid in enumerate(cids, 1):
            try:
                operation(cid)
            except (Stop, OSError, UnicodeError, subprocess.SubprocessError) as error:
                # Only Stop carries a public diagnostic. Other errors can include paths or commands.
                detail = str(error) if isinstance(error, Stop) else 'Check the private files, Docker context and Kubo.'
                raise Stop(f'{phase} stopped at approved.txt line {line}. {detail}') from None

    identify()
    if source:
        run_pass('Export', export_block)
    else:
        # Check the complete batch before allowing the first pin.
        run_pass('Staged block check', staged)
        if action == 'import':
            run_pass('Hosted import', import_block)
        if action in ('import', 'verify'):
            run_pass('Hosted verification', verify_block)
    identify()
    require(inventory(stage, digest) == cids, 'Inventory changed during transfer.')
    return len(cids)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['export', 'check', 'import', 'verify'])
    parser.add_argument('--stage', type=Path, required=True)
    parser.add_argument('--sha256', required=True, help='Independent SHA-256 of approved.txt')
    parser.add_argument('--container', required=True, help='Full ID from the selected Compose project')
    parser.add_argument('--home-peer', required=True)
    parser.add_argument('--hosted-peer', help='Required for check, import and verify')
    args = parser.parse_args()
    try:
        count = migrate(args.action, args.stage, args.sha256, args.container, args.home_peer, args.hosted_peer)
    except Stop as error:
        sys.exit(str(error))
    except (OSError, UnicodeError, subprocess.SubprocessError):
        sys.exit('Transfer stopped. Check the private files, Docker context, Kubo and local blocks before retrying.')
    print(f'{args.action}: {count} approved blocks checked')


if __name__ == '__main__':
    main()
