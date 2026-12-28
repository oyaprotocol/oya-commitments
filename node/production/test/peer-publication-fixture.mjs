// Preload only in the test inbox process. Stand in for its private Kubo RPC.
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';

let block, cid;
globalThis.fetch = async (url, { body }) => {
    const rpc = 'http://publication.invalid:5001/api/v0/';
    if (url === rpc + 'block/put?cid-codec=raw&pin=true') {
        block = Buffer.from(await body.get('file').arrayBuffer());
        cid = receiptBlockCid(block);
        return Response.json({ Key: cid });
    }
    if (block && url === rpc + `pin/ls?arg=${cid}&type=recursive`) {
        return Response.json({ Keys: { [cid]: { Type: 'recursive' } } });
    }
    if (block && url === rpc + `block/get?arg=${cid}&offline=true`) return new Response(block);
    throw new Error('Unexpected inbox RPC');
};
