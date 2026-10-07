/**
 * BullMQ Worker — runs as a SEPARATE process from the API server.
 *
 * Start with:  node src/workers/jobWorker.js
 *
 * Processes jobs: GENERATE_NOTES | GENERATE_SUMMARY | GENERATE_EMBEDDINGS | GENERATE_DIAGRAM
 */

import dotenv from 'dotenv';
dotenv.config({ quiet: true });

import dns from 'node:dns';
dns.setServers(['8.8.8.8', '8.8.4.4']);


import { Worker } from 'bullmq';
import { getRedisClient } from '../config/redis.js';
import { connectDB } from '../config/db.js';
import { genAI } from '../config/gemini.js';
import StudySession from '../models/StudySession.js';
import Job from '../models/Job.js';
import { chunkTranscript } from '../services/transcript.js';
import { storeTranscriptEmbeddings } from '../services/vectorStore.js';
import { fetchTranscript } from '../services/youtube.js';

const QUEUE_NAME = process.env.QUEUE_NAME || 'quickai-jobs';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Returns true only when a transcript string has real content.
 * Mirrors the same guard in the controller.
 */
const isValidTranscript = (t) => typeof t === 'string' && t.trim().length > 50;

/**
 * Updates the MongoDB Job document during/after processing.
 */
const updateJob = async (jobDoc, patch) => {
    if (!jobDoc) return;
    Object.assign(jobDoc, patch);
    await jobDoc.save();
};

// Connect DB before processing
await connectDB();

// ─── Job Handlers ─────────────────────────────────────────────────────────────

/**
 * GENERATE_EMBEDDINGS
 * Fetches transcript (or reuses stored one) and stores RAG chunks.
 */
const handleGenerateEmbeddings = async (jobData, jobDoc) => {
    const { studySessionId, userId } = jobData;

    const session = await StudySession.findById(studySessionId);
    if (!session) throw new Error(`StudySession ${studySessionId} not found`);

    let transcript = session.transcript;
    if (!transcript) {
        transcript = await fetchTranscript(session.videoUrl);
        session.transcript = transcript;
        await session.save();
    }

    const videoId = new URL(session.videoUrl).searchParams.get('v') || studySessionId;
    const count = await storeTranscriptEmbeddings(transcript, { userId, studySessionId, videoId });

    session.embeddingsReady = true;
    await session.save();

    return { chunksStored: count };
};

/**
 * GENERATE_NOTES
 * Generates detailed notes via Gemini for a full transcript, chunk by chunk.
 * Guards against empty chunks — never calls Gemini with no transcript content.
 */
const handleGenerateNotes = async (jobData, jobDoc) => {
    const { studySessionId } = jobData;

    const session = await StudySession.findById(studySessionId);
    if (!session) throw new Error(`StudySession ${studySessionId} not found`);

    let transcript = session.transcript;
    if (!isValidTranscript(transcript)) {
        console.log(`[Worker/Notes] session=${studySessionId} transcript not in DB, fetching from YouTube`);
        try {
            transcript = await fetchTranscript(session.videoUrl);
        } catch (fetchErr) {
            throw new Error(`Transcript unavailable for this video: ${fetchErr.message}`);
        }

        if (!isValidTranscript(transcript)) {
            throw new Error('Transcript unavailable for this video. Cannot generate notes without transcript content.');
        }

        session.transcript = transcript;
        await session.save();
    }

    const chunks = chunkTranscript(transcript);
    const model  = genAI.getGenerativeModel({ model: process.env.GEMINI_MODEL || 'gemini-3.8-flash' });
    const partNotes = [];

    console.log(`[Worker/Notes] session=${studySessionId} chunks=${chunks.length} transcriptLength=${transcript.length}`);

    for (let i = 0; i < chunks.length; i++) {
        const chunkText = chunks[i];

        // Guard: skip/throw on empty chunk
        if (!isValidTranscript(chunkText)) {
            throw new Error(
                `Part ${i + 1}/${chunks.length} has no transcript content — aborting to prevent hallucination.`
            );
        }

        console.log(`[Worker/Notes] session=${studySessionId} sending part ${i + 1}/${chunks.length} to Gemini (length=${chunkText.length})`);

        const prompt =
            `You are generating textbook-style study notes from a video transcript.\n` +
            `This is part ${i + 1} of ${chunks.length} of the transcript.\n` +
            `Generate ONLY notes based on the transcript content below. ` +
            `Do NOT invent examples, analogies, or topics not present in the transcript.\n` +
            `Include Mermaid.js diagram syntax where the transcript supports it.\n\n` +
            `Transcript Part ${i + 1}/${chunks.length}:\n${chunkText}`;

        const result = await model.generateContent(prompt);
        const notes  = result.response.text();
        partNotes.push(notes);

        // Update progress
        const progress = Math.round(((i + 1) / chunks.length) * 100);
        await updateJob(jobDoc, { progress });
    }

    // Combine only after ALL parts succeeded
    const fullNotes = partNotes.join('\n\n---\n\n');
    session.notes = fullNotes;
    await session.save();

    console.log(`[Worker/Notes] session=${studySessionId} complete, notesLength=${fullNotes.length}`);
    return { notesLength: fullNotes.length };
};

/**
 * GENERATE_SUMMARY
 */
const handleGenerateSummary = async (jobData) => {
    const { studySessionId } = jobData;

    const session = await StudySession.findById(studySessionId);
    if (!session) throw new Error(`StudySession ${studySessionId} not found`);

    let transcript = session.transcript;
    if (!transcript) {
        transcript = await fetchTranscript(session.videoUrl);
        session.transcript = transcript;
    }

    const model  = genAI.getGenerativeModel({ model: process.env.GEMINI_MODEL || 'gemini-3.8-flash' });
    const prompt = `Provide a concise, highly structured summary of the following YouTube video transcript. Highlight the main ideas, key takeaways, and output in clean Markdown.\n\nTranscript:\n${transcript}`;
    const result = await model.generateContent(prompt);
    const summary = result.response.text();

    session.summary = summary;
    await session.save();

    return { summaryLength: summary.length };
};

/**
 * PROCESS_TRANSCRIPT — fetch and store transcript only
 */
const handleProcessTranscript = async (jobData) => {
    const { studySessionId } = jobData;

    const session = await StudySession.findById(studySessionId);
    if (!session) throw new Error(`StudySession ${studySessionId} not found`);

    if (!session.transcript) {
        const transcript = await fetchTranscript(session.videoUrl);
        session.transcript = transcript;
        await session.save();
    }

    return { transcriptLength: session.transcript.length };
};

// ─── Worker ──────────────────────────────────────────────────────────────────

const connection = getRedisClient();

const worker = new Worker(
    QUEUE_NAME,
    async (bullJob) => {
        const { jobDocId, type, ...jobData } = bullJob.data;
        console.log(`[Worker] Processing job ${bullJob.id} type=${type}`);

        // Load MongoDB Job doc for status tracking
        const jobDoc = jobDocId ? await Job.findById(jobDocId) : null;
        if (jobDoc) {
            await updateJob(jobDoc, { status: 'PROCESSING', startedAt: new Date(), bullJobId: bullJob.id });
        }

        let result;
        switch (type) {
            case 'GENERATE_EMBEDDINGS':
                result = await handleGenerateEmbeddings(jobData, jobDoc);
                break;
            case 'GENERATE_NOTES':
                result = await handleGenerateNotes(jobData, jobDoc);
                break;
            case 'GENERATE_SUMMARY':
                result = await handleGenerateSummary(jobData);
                break;
            case 'PROCESS_TRANSCRIPT':
                result = await handleProcessTranscript(jobData);
                break;
            default:
                throw new Error(`Unknown job type: ${type}`);
        }

        if (jobDoc) {
            await updateJob(jobDoc, {
                status: 'COMPLETED',
                progress: 100,
                result,
                completedAt: new Date(),
            });
        }

        console.log(`[Worker] Job ${bullJob.id} completed:`, result);
        return result;
    },
    {
        connection,
        concurrency: parseInt(process.env.WORKER_CONCURRENCY || '2', 10),
    }
);

worker.on('failed', async (bullJob, err) => {
    console.error(`[Worker] Job ${bullJob?.id} failed:`, err.message);
    if (bullJob?.data?.jobDocId) {
        try {
            await Job.findByIdAndUpdate(bullJob.data.jobDocId, {
                status:   'FAILED',
                error:    err.message,
                attempts: (bullJob.attemptsMade || 0) + 1,
            });
        } catch (e) {
            console.error('[Worker] Could not update job doc:', e.message);
        }
    }
});

worker.on('error', (err) => {
    console.error('[Worker] Worker error:', err.message);
});

console.log(`✅ Worker started — listening on queue "${QUEUE_NAME}"`);
