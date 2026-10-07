import mongoose from 'mongoose';

const studySessionSchema = new mongoose.Schema({
    userId:    { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    videoUrl:  { type: String, required: true },
    title:     { type: String, required: true },
    summary:   { type: String },
    notes:     { type: String },
    // Store raw transcript so workers / RAG don't need to re-fetch from YouTube
    transcript:         { type: String, default: null },
    // True once embeddings have been generated and stored in TranscriptChunk
    embeddingsReady:    { type: Boolean, default: false },
    // diagrams: { type: String }
}, { timestamps: true });

export default mongoose.model('StudySession', studySessionSchema);
