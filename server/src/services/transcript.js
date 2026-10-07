import dotenv from 'dotenv';
dotenv.config({ quiet: true });

/**
 * Splits a transcript into chunks of at most maxChunkLength chars on sentence
 * boundaries.  Empty or whitespace-only chunks are NEVER returned.
 *
 * Used by generateDetailedNotes (sync path + worker).
 */
export const chunkTranscript = (transcript, maxChunkLength = 15000) => {
    if (!transcript || transcript.trim().length === 0) return [];

    const sentences = transcript.split('. ');
    const chunks    = [];
    let currentChunk = '';

    for (const sentence of sentences) {
        const piece = sentence.trim();
        if (!piece) continue; // skip blank sentences from split artefacts

        if (currentChunk.length === 0) {
            // Start a fresh chunk
            currentChunk = piece;
        } else if (currentChunk.length + 2 + piece.length > maxChunkLength) {
            // Current chunk is full — flush it and start a new one
            chunks.push(currentChunk.trim());
            currentChunk = piece;
        } else {
            // Append to current chunk (re-add the '. ' delimiter we split on)
            currentChunk = currentChunk + '. ' + piece;
        }
    }

    if (currentChunk.trim().length > 0) {
        chunks.push(currentChunk.trim());
    }

    // Safety filter — never return a chunk that is whitespace-only
    return chunks.filter(c => c.trim().length > 0);
};

/**
 * Splits a transcript into overlapping chunks suitable for RAG embeddings.
 *
 * Strategy: sentence-aware splitting with configurable size + overlap so
 * contextual information is preserved across chunk boundaries.
 *
 * @param {string} transcript  Full video transcript text
 * @param {object} opts
 * @param {number} opts.chunkSize     Target chars per chunk  (env: RAG_CHUNK_SIZE,    default 1000)
 * @param {number} opts.chunkOverlap  Overlap chars between   (env: RAG_CHUNK_OVERLAP, default 200)
 * @returns {{ text: string, charStart: number, charEnd: number, chunkIndex: number }[]}
 */
export const chunkTranscriptForRAG = (transcript, opts = {}) => {
    const chunkSize    = opts.chunkSize    || parseInt(process.env.RAG_CHUNK_SIZE    || '1000', 10);
    const chunkOverlap = opts.chunkOverlap || parseInt(process.env.RAG_CHUNK_OVERLAP || '200',  10);

    // Split on sentence boundaries (period+space, newline, question mark, exclamation)
    const sentenceRegex = /(?<=[.!?])\s+/;
    const sentences = transcript.split(sentenceRegex).filter(s => s.trim().length > 0);

    const chunks = [];
    let currentText  = '';
    let currentStart = 0;
    let absolutePos  = 0;

    for (const sentence of sentences) {
        const sentenceWithSpace = sentence + ' ';

        if (currentText.length + sentenceWithSpace.length > chunkSize && currentText.length > 0) {
            // Flush the current chunk
            chunks.push({
                text:       currentText.trim(),
                charStart:  currentStart,
                charEnd:    currentStart + currentText.length,
                chunkIndex: chunks.length,
            });

            // Start the next chunk with the overlap portion of the current chunk
            const overlapText = currentText.length > chunkOverlap
                ? currentText.slice(-chunkOverlap)
                : currentText;

            currentStart = currentStart + currentText.length - overlapText.length;
            currentText  = overlapText + sentenceWithSpace;
        } else {
            currentText += sentenceWithSpace;
        }

        absolutePos += sentenceWithSpace.length;
    }

    // Flush remaining
    if (currentText.trim().length > 0) {
        chunks.push({
            text:       currentText.trim(),
            charStart:  currentStart,
            charEnd:    currentStart + currentText.length,
            chunkIndex: chunks.length,
        });
    }

    // Safety filter — never return empty chunks
    return chunks.filter(c => c.text.trim().length > 0);
};
