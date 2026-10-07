import { genAI } from '../config/gemini.js';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

/**
 * Supported model: gemini-embedding-001 (3072-dim, works on v1beta via @google/generative-ai)
 *
 * Historical note: text-embedding-004 returns 404 on both v1 and v1beta with
 * @google/generative-ai@0.24.x.  gemini-embedding-001 is the correct replacement
 * and is confirmed working.  Do NOT change this back to text-embedding-004.
 */
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || 'gemini-embedding-001';

// Cached model instance — avoids re-constructing on every call
let _embeddingModel = null;
const getEmbeddingModel = () => {
    if (!_embeddingModel) {
        _embeddingModel = genAI.getGenerativeModel({ model: EMBEDDING_MODEL });
    }
    return _embeddingModel;
};

/**
 * EmbeddingService — clean abstraction so the provider can be swapped later.
 *
 * embed(text)          → Float32 vector (number[])  — 3072 dims for gemini-embedding-001
 * embedBatch(texts[])  → number[][]  (batches with concurrency limit)
 */

/**
 * Generates a single embedding vector for the given text.
 * @param {string} text
 * @returns {Promise<number[]>}
 */
export const embed = async (text) => {
    if (!text || text.trim().length === 0) {
        throw new Error('embed: text must not be empty');
    }

    const model = getEmbeddingModel();
    const result = await model.embedContent(text.trim());
    return result.embedding.values;
};

/**
 * Generates embeddings for a batch of texts with a concurrency cap to avoid
 * overwhelming the Gemini quota.
 * @param {string[]} texts
 * @param {number}   concurrency  max parallel calls (default 5)
 * @returns {Promise<number[][]>}
 */
export const embedBatch = async (texts, concurrency = 5) => {
    const results = new Array(texts.length);
    for (let i = 0; i < texts.length; i += concurrency) {
        const slice = texts.slice(i, i + concurrency);
        const embeddings = await Promise.all(slice.map((t) => embed(t)));
        embeddings.forEach((e, j) => { results[i + j] = e; });
    }
    return results;
};

/**
 * Cosine similarity between two equal-length vectors.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number}  value in [-1, 1]
 */
export const cosineSimilarity = (a, b) => {
    if (a.length !== b.length) return 0;
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot   += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
};
