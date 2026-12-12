import { existsSync } from 'node:fs';

async function importAgentModule(localSpecifier, packageSubpath) {
    try {
        return await import(localSpecifier);
    } catch (localError) {
        if (localError?.code !== 'ERR_MODULE_NOT_FOUND') {
            throw localError;
        }

        let fallback = `og-commitment-agent/${packageSubpath}`;
        try {
            if (import.meta.resolve) fallback = await import.meta.resolve(fallback);
        } catch (resolutionError) {
            // A missing fallback package should not hide a checkout dependency error.
            if (resolutionError.code === 'ERR_MODULE_NOT_FOUND' && existsSync(new URL(localSpecifier))) {
                throw localError;
            }
            throw resolutionError;
        }
        return import(fallback);
    }
}

export { importAgentModule };
