import assert from 'node:assert/strict';
import {
    inferRegistryNetworkFromChainId,
    main as registerErc8004Main,
} from './register-erc8004.mjs';

async function run() {
    assert.equal(inferRegistryNetworkFromChainId(1), 'ethereum');
    assert.equal(inferRegistryNetworkFromChainId(56), 'bsc');
    assert.equal(inferRegistryNetworkFromChainId(97), 'bsc-testnet');
    assert.equal(inferRegistryNetworkFromChainId(100), 'gnosis');
    assert.equal(inferRegistryNetworkFromChainId(137), 'polygon');
    assert.equal(inferRegistryNetworkFromChainId(143), 'monad');
    assert.equal(inferRegistryNetworkFromChainId(80002), 'polygon-amoy');
    assert.equal(inferRegistryNetworkFromChainId(8453), 'base');
    assert.equal(inferRegistryNetworkFromChainId(84532), 'base-sepolia');
    assert.equal(inferRegistryNetworkFromChainId(10143), 'monad-testnet');
    assert.equal(inferRegistryNetworkFromChainId(11155111), 'ethereum-sepolia');
    assert.equal(inferRegistryNetworkFromChainId(534351), 'scroll-testnet');
    assert.equal(inferRegistryNetworkFromChainId(534352), 'scroll');
    assert.equal(inferRegistryNetworkFromChainId(31337), undefined);

    const uri = 'https://metadata.example/agent.json';
    for (const env of [{}, { AGENT_URI: 'https://metadata.example/other.json' }]) {
        let registrationArgs;
        await assert.rejects(
            registerErc8004Main({
                argv: ['node', 'register-erc8004.mjs', `--agent-uri=${uri}`],
                env: { ...env, RPC_URL: 'https://rpc.example' },
                createValidatedReadWriteRuntimeFn: async () => ({
                    chainId: 1,
                    walletClient: {
                        writeContract({ args }) {
                            registrationArgs = args;
                            throw new Error('Captured registration');
                        },
                    },
                }),
                resolveConfiguredChainIdForScriptFn: async () => 1,
            }),
            /Captured registration/
        );
        assert.deepEqual(registrationArgs, [uri]);
    }
    await assert.rejects(registerErc8004Main({ argv: [], env: {} }), /Missing agent URI/);

    let writeContractCalled = false;
    let readFileCalled = false;
    let writeFileCalled = false;

    await assert.rejects(
        () =>
            registerErc8004Main({
                argv: ['node', 'register-erc8004.mjs', '--agent=test-agent'],
                env: {
                    RPC_URL: 'https://rpc.polygon.example',
                    AGENT_URI: 'https://example.com/agent.json',
                },
                createValidatedReadWriteRuntimeFn: async () => ({
                    publicClient: {},
                    account: { address: '0x1111111111111111111111111111111111111111' },
                    walletClient: {
                        async writeContract() {
                            writeContractCalled = true;
                            return '0xdeadbeef';
                        },
                    },
                    chainId: 137,
                }),
                resolveConfiguredChainIdForScriptFn: async () => 11155111,
                readFileFn: async () => {
                    readFileCalled = true;
                    return '{}';
                },
                writeFileFn: async () => {
                    writeFileCalled = true;
                },
            }),
        /Resolved chainId 11155111 does not match RPC_URL chainId 137/
    );
    assert.equal(writeContractCalled, false);
    assert.equal(readFileCalled, false);
    assert.equal(writeFileCalled, false);

    console.log('[test] register erc8004 OK');
}

run().catch((error) => {
    console.error('[test] register erc8004 failed:', error?.message ?? error);
    process.exit(1);
});
