import mongoose from 'mongoose';

/**
 * Records measurable GenAI evaluation metrics for every AI Q&A request.
 * Tracks latency, token counts, RAG quality, and errors.
 */
const evaluationSchema = new mongoose.Schema({
    requestId:        { type: String, required: true, unique: true }, // UUID per request
    userId:           { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    studySessionId:   { type: mongoose.Schema.Types.ObjectId, ref: 'StudySession', default: null },
    operation:        { type: String, required: true }, // 'chat', 'summarize', 'notes', etc.
    model:            { type: String, default: 'gemini-2.5-flash' },

    // Token counts reported by Gemini API
    inputTokens:      { type: Number, default: 0 },
    outputTokens:     { type: Number, default: 0 },
    totalTokens:      { type: Number, default: 0 },

    // Estimated cost in USD (rough estimate based on public Gemini pricing)
    estimatedCostUsd: { type: Number, default: 0 },

    // Latency in milliseconds
    totalLatencyMs:       { type: Number, default: 0 },
    timeToFirstTokenMs:   { type: Number, default: null }, // null for non-streaming
    retrievalLatencyMs:   { type: Number, default: null }, // null if no RAG

    // RAG metrics
    ragUsed:          { type: Boolean, default: false },
    chunksRetrieved:  { type: Number, default: 0 },
    retrievalScores:  { type: [Number], default: [] }, // cosine similarity scores of top-K chunks

    // Outcome
    status:           { type: String, enum: ['success', 'error', 'partial'], default: 'success' },
    error:            { type: String, default: null },
}, { timestamps: true });

evaluationSchema.index({ userId: 1, createdAt: -1 });
evaluationSchema.index({ studySessionId: 1 });
evaluationSchema.index({ operation: 1 });

export default mongoose.model('Evaluation', evaluationSchema);
