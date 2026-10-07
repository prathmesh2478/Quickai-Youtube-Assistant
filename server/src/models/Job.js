import mongoose from 'mongoose';

/**
 * Tracks async background jobs (notes generation, embedding, etc.)
 * so the client can poll for status without blocking the HTTP request.
 */
const jobSchema = new mongoose.Schema({
    userId:         { type: mongoose.Schema.Types.ObjectId, ref: 'User',         required: true },
    studySessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'StudySession', default: null },
    // BullMQ job id for cross-reference
    bullJobId:      { type: String, default: null },
    type:           {
        type: String,
        enum: ['GENERATE_NOTES', 'GENERATE_SUMMARY', 'PROCESS_TRANSCRIPT', 'GENERATE_EMBEDDINGS', 'GENERATE_DIAGRAM'],
        required: true,
    },
    status:         {
        type: String,
        enum: ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED'],
        default: 'PENDING',
    },
    progress:       { type: Number, default: 0, min: 0, max: 100 },
    attempts:       { type: Number, default: 0 },
    maxAttempts:    { type: Number, default: 3 },
    result:         { type: mongoose.Schema.Types.Mixed, default: null },
    error:          { type: String, default: null },
    // Idempotency key — prevents duplicate jobs for same session+type
    idempotencyKey: { type: String, unique: true, sparse: true },
    startedAt:      { type: Date, default: null },
    completedAt:    { type: Date, default: null },
}, { timestamps: true });

jobSchema.index({ userId: 1, status: 1 });
jobSchema.index({ studySessionId: 1, type: 1 });

export default mongoose.model('Job', jobSchema);
