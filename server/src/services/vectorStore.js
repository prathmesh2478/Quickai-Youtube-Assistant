import TranscriptChunk from '../models/TranscriptChunk.js';
import { embedBatch, embed, cosineSimilarity } from './embedding.js';
import { chunkTranscriptForRAG } from './transcript.js';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const DEFAULT_TOP_K = parseInt(process.env.RAG_TOP_K || '5', 10);

/**
 * Stores a video transcript as embedding chunks in MongoDB.
 * Skips re-embedding if chunks already exist for this session (idempotent).
 *
 * @param {string} transcript     Full transcript text
 * @param {object} meta           { userId, studySessionId, videoId }
 * @returns {Promise<number>}     Number of chunks stored
 */
export const storeTranscriptEmbeddings = async (transcript, meta) => {
    const { userId, studySessionId, videoId } = meta;

    // Idempotency — skip if already stored
    const existing = await TranscriptChunk.countDocuments({ studySessionId });
    if (existing > 0) {
        console.log(`[VectorStore] Session ${studySessionId} already has ${existing} chunks — skipping`);
        return existing;
    }

    const rawChunks = chunkTranscriptForRAG(transcript);
    if (rawChunks.length === 0) return 0;

    const texts = rawChunks.map(c => c.text);
    const embeddings = await embedBatch(texts);

    const docs = rawChunks.map((chunk, i) => ({
        userId,
        studySessionId,
        videoId,
        chunkIndex: chunk.chunkIndex,
        text:       chunk.text,
        embedding:  embeddings[i],
        charStart:  chunk.charStart,
        charEnd:    chunk.charEnd,
        source:     'youtube-transcript',
    }));

    await TranscriptChunk.insertMany(docs, { ordered: false });
    console.log(`[VectorStore] Stored ${docs.length} chunks for session ${studySessionId}`);
    return docs.length;
};

/**
 * Retrieves the most relevant transcript chunks for a given query.
 *
 * Security: always filters by userId AND studySessionId so a user can
 * never accidentally receive another user's data.
 *
 * @param {string} query
 * @param {object} filter         { userId, studySessionId }
 * @param {number} topK
 * @returns {Promise<{ text: string, score: number, chunkIndex: number }[]>}
 */
export const retrieveRelevantChunks = async (query, filter, topK = DEFAULT_TOP_K) => {
    const { userId, studySessionId } = filter;

    // Embed the query
    const queryEmbedding = await embed(query);

    // Fetch all chunks for this user's session (scoped — not full collection scan)
    const chunks = await TranscriptChunk
        .find({ userId, studySessionId })
        .select('text embedding chunkIndex')
        .lean();

    if (chunks.length === 0) return [];

    // Score each chunk
    const scored = chunks.map(chunk => ({
        text:       chunk.text,
        chunkIndex: chunk.chunkIndex,
        score:      cosineSimilarity(queryEmbedding, chunk.embedding),
    }));

    // Sort descending by score, take top-K
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
};

/**
 * Returns true if chunks already exist for this study session.
 */
export const hasEmbeddings = async (studySessionId) => {
    const count = await TranscriptChunk.countDocuments({ studySessionId });
    return count > 0;
};
