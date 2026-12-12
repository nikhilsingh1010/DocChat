// Downloads the embedding model into MODEL_CACHE_DIR. Run at Docker build time so the
// container starts without network access to the model hub.
import { embedQuery, EMBEDDING_DIMS, warmUpEmbeddings } from "./embeddings.js";

await warmUpEmbeddings();
const v = await embedQuery("test");
if (v.length !== EMBEDDING_DIMS) throw new Error(`expected ${EMBEDDING_DIMS} dims, got ${v.length}`);
console.log(`[model] embedding model ready (${v.length} dims)`);
