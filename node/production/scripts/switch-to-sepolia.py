#!/usr/bin/env python3
"""Switch a drained IPFS inbox and stopped worker to a new Sepolia target.

Use trusted, reviewed settings and a preinstalled pinned image. Preview each
host first. Apply the inbox first and verify it before installing worker files.
Worker startup stays with the installation's existing credential manager.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import sys

spec = importlib.util.spec_from_file_location('upgrade', Path(__file__).with_name('upgrade-node.py'))
upgrade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upgrade)
require = upgrade.require
# Public deployment shared by all Sepolia installations, from src/defaults.mjs.
LEDGER = '0xe6deb4b3c31e15dbea0f932830e2f20ba2eddaa3'
SELECTORS = {'OYA_NODE_IMAGE', 'OYA_BUNDLE_DIR', 'COMPOSE_FILE'}


def read_private(path):
    upgrade.private(path)
    return upgrade.regular(path)


def private_directory(path):
    upgrade.private(path, directory=True)
    resolved = path.resolve(strict=True)
    require(not any((parent / '.git').exists() for parent in (resolved, *resolved.parents)),
            'Keep private settings and recovery records outside Git checkouts.')


def target(value):
    require(isinstance(value, str) and re.fullmatch('[a-z0-9][a-z0-9_-]{0,63}', value), 'Invalid target.')
    return value


def check_settings(role, old, new, address, *, grant_self=False, gas_limit=None, fee_cap=None):
    """Keep existing grants unless self-publication was explicitly requested."""
    inbox = role == 'inbox'
    route = 'inbox.json' if inbox else 'worker.json'
    settings = 'inbox.json' if inbox else 'node.json'
    before, after = old[settings], new[settings]
    previous, proposed = target(old[route]['target']), target(new[route]['target'])
    require(previous != proposed, 'Choose a new target. The original execution identity is immutable.')
    require('peers' not in old[route] and 'peers' not in new[route], 'Review registry-wide permissions separately.')
    prior = before['execution'] if inbox else before
    execution = after['execution'] if inbox else after
    require(prior['mode'] == 'ipfs' and execution['mode'] == 'ledger' and execution['chainId'] == 11155111
            and execution['ledgerContract'].lower() == LEDGER, 'Expected IPFS to deployed Sepolia Ledger.')
    require(re.fullmatch('0x[0-9a-f]{40}', address) and int(address, 16), 'Invalid public node address.')
    expected = {key.lower() for key in before['allowedSigners']}
    if grant_self:
        expected.add(address)
    require(expected and {key.lower() for key in after['allowedSigners']} == expected,
            'Candidate signer grants differ from the requested policy.')
    if inbox:
        require(set(execution) == {'mode', 'chainId', 'ledgerContract', 'nodeAddress'}
                and execution['nodeAddress'].lower() == address, 'Inbox signer or execution settings differ.')
        require(before.get('databaseTls') is False, 'Only bundled PostgreSQL is supported.')
        require(after == dict(before, target=proposed, execution=execution, allowedSigners=after['allowedSigners']),
                'Unrelated inbox configuration change.')
    else:
        require(new[route] == dict(old[route], target=proposed), 'Worker route or polling settings changed.')
        require(all(after.get(k) == v for k, v in before.items() if k not in ('mode', 'allowedSigners')),
                'Existing worker settings changed.')
        require(gas_limit and fee_cap and type(after['gasLimit']) is int and 0 < after['gasLimit'] <= gas_limit
                and re.fullmatch('[1-9][0-9]*', after['maxFeePerGasWei']) and int(after['maxFeePerGasWei']) <= fee_cap,
                'Set both worker gas ceilings and keep the candidate within them.')
    return previous, proposed


def snapshot(env, old, new):
    # psql quotes the two validated target names as SQL literals. Never select payloads or raw transactions.
    sql = b"""BEGIN READ ONLY;
    SELECT json_build_object(
      'old_ipfs', EXISTS(SELECT 1 FROM oya_inbox_targets WHERE target=:'old' AND execution='{"mode":"ipfs"}'::jsonb),
      'new_exists', EXISTS(SELECT 1 FROM oya_inbox_targets WHERE target=:'new'),
      'pending', count(*) FILTER (WHERE target=:'old' AND status IN ('queued','processing')),
      'retained', count(*) FILTER (WHERE target=:'old'),
      'received', count(*) FILTER (WHERE target=:'new'),
      'published_bytes', count(cid) FILTER (WHERE target=:'new'),
      'attempts', max(attempts) FILTER (WHERE target=:'new'),
      'signed_transactions', count(transaction_data) FILTER (WHERE target=:'new'),
      'failed', count(*) FILTER (WHERE target=:'new' AND status='failed'),
      'logged', count(*) FILTER (WHERE target=:'new' AND status='logged'))
    FROM oya_inbox_jobs WHERE target IN (:'old', :'new');
    COMMIT;"""
    result = upgrade.compose(env, 'exec', '-T', 'postgres', 'psql', '-XqAt', '-U', 'oya', '-d', 'oya',
                             '-v', 'ON_ERROR_STOP=1', '-v', 'old=' + old, '-v', 'new=' + new, '-f', '-', input=sql)
    return json.loads(result)


def drained(counts):
    require(counts['old_ipfs'] and not counts['new_exists'] and counts['pending'] == 0,
            'Original IPFS target missing, queue still active, or new target already exists.')


def switch_inbox(old_env, env, targets, journal, install):
    journal.save('stopping-inbox')
    upgrade.compose(old_env, 'stop', 'inbox')
    upgrade.verify_stopped(old_env, 'inbox', require_clean=True)
    counts = snapshot(old_env, *targets)
    drained(counts)
    upgrade.backup_database(journal, old_env)
    install()
    journal.save('starting-inbox')
    try:
        upgrade.compose(env, 'up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '120', 'inbox')
        live = upgrade.inventory(env)['inbox']
        require(live['Config']['Image'] == env['OYA_NODE_IMAGE'] and live['State']['Health']['Status'] == 'healthy',
                'Unexpected inbox image or health.')
        after = snapshot(env, *targets)
        require(after['old_ipfs'] and after['new_exists'] and after['retained'] == counts['retained'],
                'Check target history and database selection.')
    except BaseException:
        upgrade.compose(env, 'stop', 'inbox')
        raise


def run(args):
    if args.action == 'status':
        require(args.role == 'inbox' and args.previous_target, 'Status needs the inbox and previous target.')
        private_directory(args.directory)
        _, env, _ = upgrade.read_exports(args.directory / 'compose.env', os.environ)
        current = target(json.loads(read_private(args.directory / 'inbox.json'))['target'])
        print(json.dumps(snapshot(env, target(args.previous_target), current), sort_keys=True))
        return
    require(args.candidate and args.node_address, 'Select a candidate directory and approved public node address.')
    root, candidate = args.directory.absolute(), args.candidate.absolute()
    inbox = args.role == 'inbox'
    for path in (root, candidate):
        private_directory(path)
    names = ['inbox.json'] if inbox else ['worker.json', 'node.json']
    originals = {name: read_private(root / name) for name in names + ['compose.env']}
    replacements = {name: read_private(candidate / name) for name in originals}
    def settings(files):
        return {name: json.loads(files[name]) for name in names}
    targets = check_settings(args.role, settings(originals), settings(replacements), args.node_address.lower(),
                             grant_self=args.grant_self, gas_limit=args.max_gas, fee_cap=args.max_fee_per_gas_wei)
    _, old_env, _ = upgrade.read_exports(root / 'compose.env', os.environ)
    _, env, _ = upgrade.read_exports(candidate / 'compose.env', os.environ)
    directory_key = 'OYA_INBOX_DIR' if inbox else 'OYA_LOCAL_DIR'
    require(env[directory_key] == str(root) and all(env.get(k) == old_env.get(k)
            for k in (env.keys() | old_env.keys()) - SELECTORS), 'Project, paths or private overrides changed.')
    pin = env['OYA_NODE_IMAGE']
    require(re.fullmatch(r'[a-z0-9./:_-]+@sha256:[0-9a-f]{64}', pin), 'Use a pinned image.')
    image = upgrade.json_command(['docker', 'image', 'inspect', pin], env)[0]
    require(pin in image['RepoDigests'], 'Expected image must already be installed.')
    service = 'inbox' if inbox else 'node'
    model = upgrade.render(env)
    require(model['services'][service]['image'] == pin, 'Compose selected a different image.')
    prior_model = upgrade.render(old_env)
    require(model['name'] == prior_model['name'] and model.get('volumes') == prior_model.get('volumes'),
            'Compose project or volumes changed.')
    if inbox:
        require('postgres' in model['services'], 'Use the bundled PostgreSQL service.')
        expected = upgrade.remap(prior_model, old_env['OYA_BUNDLE_DIR'], env['OYA_BUNDLE_DIR'])
        expected['services']['inbox']['image'] = pin
        require(model == expected, 'Unexpected inbox Compose change.')
        upgrade.verify_dependency_assets(prior_model, model, 'inbox')
        counts = snapshot(old_env, *targets)
        print('Queue:', json.dumps(counts, sort_keys=True))
        drained(counts)
    else:
        require(model['services']['ipfs'] == prior_model['services']['ipfs'], 'Kubo configuration changed.')
        upgrade.verify_stopped(old_env, 'node', require_clean=False)
        evidence = 'mycelium-evidence.json'
        if '--mycelium-days' in model['services']['node']['command']:
            require(not os.path.lexists(root / evidence), 'Preserve existing evidence settings.')
            private_directory(root / 'mycelium')
            replacements[evidence] = read_private(candidate / evidence)
    # Match hosts by the digest without printing private registry paths or target names.
    print(args.role, 'IPFS to Sepolia, image', pin.split('@')[1], flush=True)
    if args.action == 'preview':
        return
    require(args.workers_stopped if inbox else args.inbox_ready == targets[1],
            'Confirm stopped workers for inbox or the verified new inbox target for worker.')
    journal = upgrade.Journal(root, args.role, pin)
    try:
        for name, data in originals.items():
            upgrade.atomic(journal.path / name, data)
        journal.save('settings-backed-up', targets=targets)
        def install():
            require(all(read_private(root / k) == v for k, v in originals.items()), 'Settings changed during switch.')
            require(all(not os.path.lexists(root / k) for k in replacements.keys() - originals.keys()),
                    'New settings already exist.')
            journal.save('installing-settings')
            for name, data in replacements.items():
                upgrade.atomic(root / name, data)
        if inbox:
            switch_inbox(old_env, env, targets, journal, install)
        else:
            upgrade.verify_stopped(old_env, 'node', require_clean=False)
            install()
        journal.complete('inbox-healthy' if inbox else 'worker-settings-installed')
    finally:
        journal.close()
    print('Inbox healthy. Verify HTTPS before worker startup.' if inbox else 'Use the existing worker startup procedure.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['preview', 'apply', 'status'])
    parser.add_argument('--role', choices=['worker', 'inbox'], required=True)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--candidate', type=Path)
    parser.add_argument('--node-address')
    parser.add_argument('--grant-self', action='store_true', help='Add the node signer to the existing explicit grants')
    parser.add_argument('--max-gas', type=int, help='Worker gas limit ceiling per transaction')
    parser.add_argument('--max-fee-per-gas-wei', type=int, help='Worker fee cap ceiling in wei per gas')
    parser.add_argument('--previous-target')
    parser.add_argument('--workers-stopped', action='store_true')
    parser.add_argument('--inbox-ready', metavar='TARGET')
    os.umask(0o077)
    try:
        run(parser.parse_args())
    except upgrade.UpgradeError as error:
        sys.exit(str(error))
    except (OSError, TypeError, KeyError, ValueError, IndexError, AttributeError):
        sys.exit('Check private settings, Docker and the recovery journal. Raw inputs withheld.')
