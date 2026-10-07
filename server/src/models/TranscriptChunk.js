import mongoose from 'mongoose';

/**
 * Stores individual RAG chunks with their embeddings for vector similarity search.
 * Each chunk belongs to one user's study session, ensuring strict data isolation.
 */
const transcriptChunkSchema = new mongoose.Schema({
    userId:         { type: mongoose.Schema.Types.ObjectId, ref: 'User',         required: true },
    studySessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'StudySession', required: true },
    videoId:        { type: String, required: true },
    chunkIndex:     { type: Number, required: true },
    text:           { type: String, required: true },
    // The embedding vector (array of floats) from text-embedding-004
    embedding:      { type: [Number], required: true },
    // Original character range in the full transcript for provenance
    charStart:      { type: Number, default: 0 },
    charEnd:        { type: Number, default: 0 },
    source:         { type: String, default: 'youtube-transcript' },
}, { timestamps: true });

// Compound index — ensures we can efficiently find all chunks for a session
transcriptChunkSchema.index({ studySessionId: 1, chunkIndex: 1 });
// Index for fast user-scoped queries
transcriptChunkSchema.index({ userId: 1, videoId: 1 });

export default mongoose.model('TranscriptChunk', transcriptChunkSchema);
