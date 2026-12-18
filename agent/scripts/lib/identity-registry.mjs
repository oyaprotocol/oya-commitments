import { getArgValue } from './cli-runtime.mjs';

const ethereumRegistry = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
const sepoliaRegistry = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
const networks = [
    { chainId: 1, name: 'ethereum', registry: ethereumRegistry },
    { chainId: 56, name: 'bsc', registry: ethereumRegistry },
    { chainId: 97, name: 'bsc-testnet', registry: sepoliaRegistry },
    { chainId: 100, name: 'gnosis', registry: sepoliaRegistry },
    { chainId: 137, name: 'polygon', registry: ethereumRegistry },
    { chainId: 143, name: 'monad', registry: ethereumRegistry },
    { chainId: 80002, name: 'polygon-amoy', registry: sepoliaRegistry },
    { chainId: 8453, name: 'base', registry: ethereumRegistry },
    { chainId: 84532, name: 'base-sepolia', registry: sepoliaRegistry },
    { chainId: 10143, name: 'monad-testnet', registry: sepoliaRegistry },
    { chainId: 11155111, name: 'ethereum-sepolia', registry: sepoliaRegistry },
    { chainId: 534351, name: 'scroll-testnet', registry: sepoliaRegistry },
    { chainId: 534352, name: 'scroll', registry: ethereumRegistry },
];

export function inferRegistryNetworkFromChainId(chainId) {
    return networks.find(network => network.chainId === Number(chainId))?.name;
}

export function resolveIdentityRegistry(chainId, argv = process.argv, env = process.env) {
    const network = getArgValue('--network=', argv) ?? env.AGENT_NETWORK ?? inferRegistryNetworkFromChainId(chainId);
    const registry = getArgValue('--agent-registry=', argv) ?? env.AGENT_REGISTRY
        ?? networks.find(entry => entry.name === network)?.registry;
    if (!registry) {
        throw new Error(`No IdentityRegistry configured for chainId ${chainId}. Provide --agent-registry or set AGENT_NETWORK.`);
    }
    return registry;
}
