import { v4 as uuidv4 } from 'uuid';
import { genAI } from '../config/gemini.js';
import StudySession from '../models/StudySession.js';
import ChatHistory from '../models/ChatHistory.js';
import User from '../models/User.js';
import { chunkTranscript } from '../services/transcript.js';
import { fetchTranscript } from '../services/youtube.js';
import { storeTranscriptEmbeddings, retrieveRelevantChunks, hasEmbeddings } from '../services/vectorStore.js';
import { recordEvaluation, extractTokenCounts } from '../services/evaluation.js';
import { cacheGet, cacheSet } from '../config/redis.js';

const CACHE_TTL        = parseInt(process.env.CACHE_TTL       || '300',  10); // 5 min
const RAG_TOP_K        = parseInt(process.env.RAG_TOP_K       || '5',    10);
// Read from env so the model can be changed without a code edit.
// The 404 error "no longer available to new users" means your API key needs
// a new model name. Update GEMINI_MODEL in .env to the model your key supports.
const GEMINI_MODEL     = process.env.GEMINI_MODEL || 'gemini-3.8-flash';

// ─── Helper ──────────────────────────────────────────────────────────────────

const extractVideoId = (videoUrl) => {
    try {
        const url = new URL(videoUrl);
        return url.searchParams.get('v') || url.pathname.replace('/', '');
    } catch {
        return videoUrl;
    }
};

// ─── GET ME ──────────────────────────────────────────────────────────────────

export const getMe = async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('-password');
        res.status(200).json({ success: true, user });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// ─── SUMMARIZE VIDEO ─────────────────────────────────────────────────────────

export const summarizeVideo = async (req, res) => {
    const requestId = uuidv4();
    const t0        = Date.now();

    try {
        const userId = req.user.id;
        let { videoUrl, title, transcript } = req.body;

        if (!videoUrl) {
            return res.status(400).json({ success: false, message: 'Video URL is required' });
        }

        // ── Redis cache check ──
        const videoId  = extractVideoId(videoUrl);
        const cacheKey = `summary:${userId}:${videoId}`;
        const cached   = await cacheGet(cacheKey);
        if (cached) {
            console.log(`[Cache HIT] ${cacheKey}`);
            return res.status(200).json({ success: true, sessionId: cached.sessionId, summary: cached.summary, cached: true });
        }

        if (!transcript) {
            transcript = await fetchTranscript(videoUrl);
        }

        const prompt = `Provide a concise, highly structured summary of the following YouTube video transcript. Highlight the main ideas, key takeaways, and output in clean Markdown.\n\nTranscript:\n${transcript}`;
        const model  = genAI.getGenerativeModel({ model: GEMINI_MODEL });

        const geminiStart = Date.now();
        const result      = await model.generateContent(prompt);
        const summary     = result.response.text();
        const geminiMs    = Date.now() - geminiStart;

        const session = await StudySession.create({
            userId,
            videoUrl,
            title:      title || 'YouTube Video Summary',
            summary,
            transcript,
            embeddingsReady: false,
        });

        // Kick off background embedding (non-blocking, best-effort)
        storeTranscriptEmbeddings(transcript, { userId, studySessionId: session._id, videoId })
            .then(() => StudySession.findByIdAndUpdate(session._id, { embeddingsReady: true }))
            .catch(err => console.warn('[RAG] Background embedding failed:', err.message));

        // Cache the result
        await cacheSet(cacheKey, { sessionId: session._id, summary }, CACHE_TTL);

        // Evaluation
        const { inputTokens, outputTokens } = extractTokenCounts(result.response);
        await recordEvaluation({
            requestId, userId,
            studySessionId: session._id,
            operation:      'summarize',
            model:          GEMINI_MODEL,
            inputTokens,    outputTokens,
            totalLatencyMs: Date.now() - t0,
            status:         'success',
        });

        res.status(200).json({ success: true, sessionId: session._id, summary });
    } catch (error) {
        await recordEvaluation({
            requestId, userId: req.user?.id,
            operation: 'summarize', status: 'error',
            error: error.message, totalLatencyMs: Date.now() - t0,
        });
        res.status(500).json({ success: false, message: error.message || 'Failed to summarize video' });
    }
};

// ─── CHAT WITH VIDEO (RAG + Streaming SSE) ───────────────────────────────────

export const chatWithVideo = async (req, res) => {
    const requestId = uuidv4();
    const t0        = Date.now();

    try {
        const { sessionId, videoId, videoUrl, title, message, transcript, stream } = req.body;
        const userId = req.user.id;
        const useStream = stream !== false; // default: streaming ON

        // ── Resolve / create session ──
        let currentSessionId = sessionId;

        if (!currentSessionId) {
            const url = videoUrl || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : null);
            if (!url) return res.status(400).json({ success: false, message: 'Video URL required to start chat' });

            let session = await StudySession.findOne({ userId, videoUrl: url }).sort({ createdAt: -1 });
            if (!session) {
                session = await StudySession.create({
                    userId,
                    videoUrl: url,
                    title:    title || 'YouTube Video',
                    transcript: transcript || null,
                });
            } else if (transcript && !session.transcript) {
                session.transcript = transcript;
                await session.save();
            }
            currentSessionId = session._id;
        }

        // ── Load or init ChatHistory ──
        let chatHistory = await ChatHistory.findOne({ sessionId: currentSessionId });

        if (!chatHistory) {
            // Seed with transcript as system context
            const contextText = transcript
                || (await StudySession.findById(currentSessionId))?.transcript
                || '';

            chatHistory = await ChatHistory.create({
                sessionId: currentSessionId,
                messages: [{
                    role:    'user',
                    content: `System Context: Answer questions about this video transcript.\n\nTranscript: ${contextText}`,
                }, {
                    role:    'model',
                    content: 'Understood. I have analyzed the transcript and am ready to answer questions about it.',
                }],
            });
        }

        // ── RAG Retrieval ──────────────────────────────────────────────────
        let ragContext      = '';
        let chunksRetrieved = 0;
        let retrievalScores = [];
        let retrievalLatencyMs = null;
        let ragUsed         = false;

        try {
            // Check if embeddings exist; if not, generate on-demand
            const session = await StudySession.findById(currentSessionId);
            const embReady = await hasEmbeddings(currentSessionId);

            if (!embReady && session?.transcript) {
                const vid = extractVideoId(session.videoUrl);
                await storeTranscriptEmbeddings(session.transcript, {
                    userId,
                    studySessionId: currentSessionId,
                    videoId: vid,
                });
                await StudySession.findByIdAndUpdate(currentSessionId, { embeddingsReady: true });
            }

            if (await hasEmbeddings(currentSessionId)) {
                const rStart  = Date.now();
                const chunks  = await retrieveRelevantChunks(
                    message,
                    { userId, studySessionId: currentSessionId },
                    RAG_TOP_K
                );
                retrievalLatencyMs = Date.now() - rStart;

                if (chunks.length > 0) {
                    ragContext      = chunks.map((c, i) => `[Context ${i + 1}]:\n${c.text}`).join('\n\n');
                    chunksRetrieved = chunks.length;
                    retrievalScores = chunks.map(c => parseFloat(c.score.toFixed(4)));
                    ragUsed         = true;
                }
            }
        } catch (ragErr) {
            // RAG failed — log and fall back to plain Gemini chat
            console.warn('[RAG] Retrieval failed, falling back:', ragErr.message);
        }

        // ── Build RAG-augmented user message ──
        const augmentedMessage = ragUsed
            ? `Use the following retrieved context to answer the question. If the answer is not in the context, say so clearly and do not invent information.\n\n${ragContext}\n\n---\nUser Question: ${message}`
            : message;

        // ── Format history for Gemini ──
        const formattedHistory = chatHistory.messages.map(m => ({
            role:  m.role,
            parts: [{ text: m.content }],
        }));

        const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });
        const chat  = model.startChat({ history: formattedHistory });

        // ── STREAMING path ────────────────────────────────────────────────
        if (useStream) {
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders();

            let fullResponse    = '';
            let timeToFirstToken = null;
            let inputTokens = 0, outputTokens = 0;

            try {
                const streamResult = await chat.sendMessageStream(augmentedMessage);

                for await (const chunk of streamResult.stream) {
                    const text = chunk.text();
                    if (text) {
                        if (timeToFirstToken === null) {
                            timeToFirstToken = Date.now() - t0;
                        }
                        fullResponse += text;
                        // SSE format
                        res.write(`data: ${JSON.stringify({ chunk: text })}\n\n`);
                    }
                }

                // Extract token usage from aggregated response
                const finalResponse = await streamResult.response;
                const tokens = extractTokenCounts(finalResponse);
                inputTokens  = tokens.inputTokens;
                outputTokens = tokens.outputTokens;

                // ── Persist final response ──
                chatHistory.messages.push({ role: 'user',  content: message });
                chatHistory.messages.push({ role: 'model', content: fullResponse });
                await chatHistory.save();

                // Signal completion
                res.write(`data: ${JSON.stringify({ done: true, sessionId: currentSessionId })}\n\n`);
                res.end();

            } catch (streamErr) {
                res.write(`data: ${JSON.stringify({ error: streamErr.message })}\n\n`);
                res.end();

                await recordEvaluation({
                    requestId, userId,
                    studySessionId: currentSessionId,
                    operation: 'chat-stream', status: 'error',
                    error: streamErr.message,
                    totalLatencyMs: Date.now() - t0,
                    ragUsed, chunksRetrieved, retrievalScores, retrievalLatencyMs,
                });
                return;
            }

            // Evaluation for stream
            await recordEvaluation({
                requestId, userId,
                studySessionId: currentSessionId,
                operation:          'chat-stream',
                model:              GEMINI_MODEL,
                inputTokens,        outputTokens,
                totalLatencyMs:     Date.now() - t0,
                timeToFirstTokenMs: timeToFirstToken,
                retrievalLatencyMs,
                ragUsed,            chunksRetrieved,   retrievalScores,
                status:             'success',
            });
            return;
        }

        // ── NON-STREAMING path (fallback for extension / older clients) ─
        const result       = await chat.sendMessage(augmentedMessage);
        const responseText = result.response.text();

        chatHistory.messages.push({ role: 'user',  content: message });
        chatHistory.messages.push({ role: 'model', content: responseText });
        await chatHistory.save();

        const { inputTokens, outputTokens } = extractTokenCounts(result.response);
        await recordEvaluation({
            requestId, userId,
            studySessionId: currentSessionId,
            operation:      'chat',
            model:          GEMINI_MODEL,
            inputTokens,    outputTokens,
            totalLatencyMs: Date.now() - t0,
            retrievalLatencyMs,
            ragUsed,        chunksRetrieved, retrievalScores,
            status:         'success',
        });

        res.status(200).json({ success: true, response: responseText, sessionId: currentSessionId });

    } catch (error) {
        console.error('[chatWithVideo]', error);
        await recordEvaluation({
            requestId, userId: req.user?.id,
            operation: 'chat', status: 'error',
            error: error.message, totalLatencyMs: Date.now() - t0,
        });
        if (!res.headersSent) {
            res.status(500).json({ success: false, message: error.message || 'Failed to process chat' });
        }
    }
};

// ─── GENERATE DETAILED NOTES ─────────────────────────────────────────────────

/**
 * Validates that a transcript string is genuinely usable.
 * Returns false for null, undefined, empty string, or pure whitespace.
 */
const isValidTranscript = (t) => typeof t === 'string' && t.trim().length > 50;

/**
 * Generates notes for ONE transcript chunk with strict validation.
 * Throws if the chunk text is empty so the caller never reaches Gemini with no content.
 *
 * @param {object} model     - Gemini model instance
 * @param {string} chunkText - The actual transcript text for this part
 * @param {number} partNum   - 1-based part number
 * @param {number} totalParts
 * @param {string} videoId   - For logging only
 * @param {string} requestId - For logging only
 * @returns {Promise<string>} - Generated notes markdown
 */
const generateNotesForChunk = async (model, chunkText, partNum, totalParts, videoId, requestId) => {
    // ── Guard: reject empty or whitespace-only chunks before calling Gemini ──
    if (!isValidTranscript(chunkText)) {
        throw new Error(
            `[Notes] Part ${partNum}/${totalParts} for video "${videoId}" has no transcript content. ` +
            `Refusing to call Gemini with an empty chunk (requestId=${requestId}).`
        );
    }

    console.log(
        `[Notes] requestId=${requestId} videoId=${videoId} ` +
        `Sending part ${partNum}/${totalParts} to Gemini (chunkLength=${chunkText.length})`
    );

    const prompt =
        `You are generating textbook-style study notes from a video transcript.\n` +
        `This is part ${partNum} of ${totalParts} of the transcript.\n` +
        `Generate ONLY notes based on the transcript content below. ` +
        `Do NOT invent examples, analogies, or topics that are not present in the transcript.\n` +
        `Include Mermaid.js diagram syntax where the transcript content supports it.\n\n` +
        `Transcript Part ${partNum}/${totalParts}:\n${chunkText}`;

    const result = await model.generateContent(prompt);
    const notes  = result.response.text();

    console.log(
        `[Notes] requestId=${requestId} videoId=${videoId} ` +
        `Part ${partNum}/${totalParts} complete (notesLength=${notes.length})`
    );

    return notes;
};

export const generateDetailedNotes = async (req, res) => {
    const requestId = uuidv4();
    const t0        = Date.now();

    try {
        const { sessionId, videoUrl, title, transcript } = req.body;
        const userId  = req.user.id;
        const videoId = videoUrl ? extractVideoId(videoUrl) : (sessionId || 'unknown');

        console.log(
            `[Notes] requestId=${requestId} userId=${userId} videoId=${videoId} ` +
            `sessionId=${sessionId || 'none'} transcriptProvided=${isValidTranscript(transcript)}`
        );

        if (!transcript && !sessionId && !videoUrl) {
            return res.status(400).json({ success: false, message: 'transcript, sessionId, or videoUrl is required' });
        }

        // ── Resolve / create session ──
        let currentSessionId = sessionId;

        if (!currentSessionId) {
            if (!videoUrl) {
                return res.status(400).json({ success: false, message: 'Video URL required to generate notes' });
            }

            let session = await StudySession.findOne({ userId, videoUrl }).sort({ createdAt: -1 });
            if (!session) {
                session = await StudySession.create({
                    userId, videoUrl,
                    title:      title || 'YouTube Video',
                    transcript: isValidTranscript(transcript) ? transcript : null,
                });
            } else if (isValidTranscript(transcript) && !session.transcript) {
                session.transcript = transcript;
                await session.save();
            }
            currentSessionId = session._id;
        } else if (isValidTranscript(transcript)) {
            // Update existing session with transcript if missing
            const session = await StudySession.findOne({ _id: currentSessionId, userId });
            if (session && !session.transcript) {
                session.transcript = transcript;
                await session.save();
            }
        }

        // ── Check notes cache (keyed by userId + sessionId, so different videos never collide) ──
        const cacheKey = `notes:${userId}:${currentSessionId}`;
        const cached   = await cacheGet(cacheKey);
        if (cached) {
            console.log(`[Notes] requestId=${requestId} Cache HIT key=${cacheKey}`);
            return res.status(200).json({
                success: true, notes: cached.notes,
                sessionId: currentSessionId, cached: true,
            });
        }
        console.log(`[Notes] requestId=${requestId} Cache MISS key=${cacheKey}`);

        // ── Resolve the transcript to use ──
        // Priority: request body > session in DB > fetch from YouTube
        let resolvedTranscript = null;

        if (isValidTranscript(transcript)) {
            resolvedTranscript = transcript.trim();
            console.log(`[Notes] requestId=${requestId} Using transcript from request body (length=${resolvedTranscript.length})`);
        } else {
            // Try loading from the session document
            const session = await StudySession.findById(currentSessionId);
            if (isValidTranscript(session?.transcript)) {
                resolvedTranscript = session.transcript.trim();
                console.log(`[Notes] requestId=${requestId} Using transcript from StudySession (length=${resolvedTranscript.length})`);
            } else if (session?.videoUrl) {
                // Last resort: fetch from YouTube
                console.log(`[Notes] requestId=${requestId} Fetching transcript from YouTube for videoId=${videoId}`);
                try {
                    const fetched = await fetchTranscript(session.videoUrl);
                    if (isValidTranscript(fetched)) {
                        resolvedTranscript = fetched.trim();
                        // Persist so future requests don't need to re-fetch
                        await StudySession.findByIdAndUpdate(currentSessionId, { transcript: resolvedTranscript });
                        console.log(`[Notes] requestId=${requestId} Fetched transcript OK (length=${resolvedTranscript.length})`);
                    }
                } catch (fetchErr) {
                    console.error(`[Notes] requestId=${requestId} YouTube fetch failed:`, fetchErr.message);
                }
            }
        }

        // ── Hard stop if transcript is still unavailable ──
        if (!isValidTranscript(resolvedTranscript)) {
            console.error(
                `[Notes] requestId=${requestId} videoId=${videoId} ` +
                `Transcript unavailable — aborting notes generation. Will NOT call Gemini.`
            );
            return res.status(422).json({
                success: false,
                message: 'Transcript unavailable for this video. Please try again, or make sure the video has captions enabled.',
            });
        }

        // ── For long transcripts, use the async queue (Redis + BullMQ) ──
        const { getJobQueue } = await import('../config/queue.js');
        const queue = getJobQueue();

        if (queue && resolvedTranscript.length > 5000) {
            const { default: Job } = await import('../models/Job.js');

            const idempotencyKey = `${userId}:GENERATE_NOTES:${currentSessionId}`;

            // Active job already exists — return it
            const activeJob = await Job.findOne({
                idempotencyKey,
                status: { $in: ['PENDING', 'PROCESSING'] },
            });
            if (activeJob) {
                console.log(`[Notes] requestId=${requestId} Returning existing active job ${activeJob._id}`);
                return res.status(202).json({
                    success: true, async: true,
                    jobId: activeJob._id,
                    message: 'Notes generation already in progress',
                });
            }

            // A previous FAILED/COMPLETED job with the same key exists — clear it so we can retry
            await Job.deleteOne({ idempotencyKey, status: { $in: ['FAILED', 'COMPLETED', 'CANCELLED'] } });

            const jobDoc = await Job.create({
                userId,
                studySessionId: currentSessionId,
                type:           'GENERATE_NOTES',
                status:         'PENDING',
                idempotencyKey,
                maxAttempts:    3,
            });

            console.log(
                `[Notes] requestId=${requestId} Enqueuing async job ${jobDoc._id} ` +
                `videoId=${videoId} transcriptLength=${resolvedTranscript.length}`
            );

            await queue.add('GENERATE_NOTES', {
                jobDocId:       jobDoc._id.toString(),
                type:           'GENERATE_NOTES',
                userId,
                studySessionId: currentSessionId.toString(),
            }, { jobId: `GENERATE_NOTES-${jobDoc._id}` });

            return res.status(202).json({
                success: true,
                async:   true,
                jobId:   jobDoc._id,
                message: 'Notes generation started. Poll GET /api/jobs/:jobId for progress.',
            });
        }

        // ── Synchronous path ──────────────────────────────────────────────
        const chunks = chunkTranscript(resolvedTranscript);
        console.log(
            `[Notes] requestId=${requestId} videoId=${videoId} ` +
            `Synchronous generation: ${chunks.length} chunk(s), totalTranscriptLength=${resolvedTranscript.length}`
        );

        const model    = genAI.getGenerativeModel({ model: GEMINI_MODEL });
        const partNotes = [];

        for (let i = 0; i < chunks.length; i++) {
            // Each chunk is validated inside generateNotesForChunk — throws if empty
            const notes = await generateNotesForChunk(
                model, chunks[i], i + 1, chunks.length, videoId, requestId
            );
            partNotes.push(notes);
        }

        // Combine only after ALL parts succeeded
        const fullNotes = partNotes.join('\n\n---\n\n');

        await StudySession.findByIdAndUpdate(currentSessionId, { notes: fullNotes });
        await cacheSet(cacheKey, { notes: fullNotes }, CACHE_TTL * 4);

        console.log(
            `[Notes] requestId=${requestId} videoId=${videoId} ` +
            `Complete: ${chunks.length} part(s), totalNotesLength=${fullNotes.length} ` +
            `latencyMs=${Date.now() - t0}`
        );

        await recordEvaluation({
            requestId, userId,
            studySessionId: currentSessionId,
            operation:      'notes',
            model:          GEMINI_MODEL,
            totalLatencyMs: Date.now() - t0,
            status:         'success',
        });

        res.status(200).json({ success: true, notes: fullNotes, sessionId: currentSessionId });

    } catch (error) {
        console.error(`[Notes] requestId=${requestId} ERROR:`, error.message);
        await recordEvaluation({
            requestId, userId: req.user?.id,
            operation: 'notes', status: 'error',
            error: error.message, totalLatencyMs: Date.now() - t0,
        });
        res.status(500).json({ success: false, message: error.message || 'Failed to generate detailed notes' });
    }
};

// ─── GET RECENT SESSIONS ─────────────────────────────────────────────────────

export const getRecentSessions = async (req, res) => {
    try {
        const userId = req.user.id;
        const sessions = await StudySession.find({ userId })
            .sort({ createdAt: -1 })
            .limit(10)
            .select('title videoUrl createdAt embeddingsReady');

        res.status(200).json({ success: true, sessions });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// ─── GET TRANSCRIPT BY VIDEO ID ──────────────────────────────────────────────

export const getTranscriptByVideoId = async (req, res) => {
    try {
        const { videoId } = req.params;
        const userId      = req.user.id;

        // Check Redis cache first
        const cacheKey = `transcript:${videoId}`;
        const cached   = await cacheGet(cacheKey);
        if (cached) {
            return res.status(200).json({ success: true, transcript: cached, cached: true });
        }

        const transcript = await fetchTranscript(`https://www.youtube.com/watch?v=${videoId}`);

        if (!transcript) {
            return res.status(404).json({ success: false, message: 'Transcript not found or disabled.' });
        }

        // Cache for 10 minutes — transcripts don't change
        await cacheSet(cacheKey, transcript, 600);

        res.status(200).json({ success: true, transcript });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
