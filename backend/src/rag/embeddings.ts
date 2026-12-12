import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { config } from "../config.js";

/**
 * Local embeddings (bge-small-en-v1.5, 384 dims) computed in-process.
 * Full document text never leaves this server for indexing; only the passages
 * picked for an answer are sent to the LLM.
 */
export const EMBEDDING_DIMS = 384;

// bge models expect this instruction on queries (not on passages).
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

env.cacheDir = config.MODEL_CACHE_DIR;
if (process.env.EMBEDDINGS_OFFLINE === "true") env.allowRemoteModels = false;

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise) {
    extractorPromise = pipeline("feature-extraction", config.EMBEDDING_MODEL, { dtype: "q8" }).catch(
      (err: unknown) => {
        extractorPromise = null; // allow a retry on the next call
        throw err;
      },
    ) as Promise<FeatureExtractionPipeline>;
  }
  return extractorPromise;
}

async function embed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const extractor = await getExtractor();
  const output = await extractor(texts, { pooling: "cls", normalize: true });
  return output.tolist() as number[][];
}

/** Embed document passages in small batches to bound memory use. */
export async function embedPassages(
  texts: string[],
  onProgress?: (done: number) => void | Promise<void>,
): Promise<number[][]> {
  const batchSize = 16;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    out.push(...(await embed(texts.slice(i, i + batchSize))));
    await onProgress?.(Math.min(i + batchSize, texts.length));
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const [vector] = await embed([QUERY_PREFIX + text]);
  return vector;
}

/** Load the model ahead of the first request (and at Docker build time). */
export async function warmUpEmbeddings(): Promise<void> {
  await embed(["warm up"]);
}
