import { realpath } from 'node:fs/promises';

export async function isMain(meta, entry = process.argv[1]) {
    if (meta.main !== undefined) return meta.main;
    if (!entry) return false;
    // Older Node releases can leave a symlink in argv even when the module path is canonical.
    return meta.filename === entry || meta.filename === await realpath(entry).catch(() => null);
}
