import Evaluation from '../models/Evaluation.js';

// Rough Gemini Flash pricing (USD per 1M tokens) — update if pricing changes
const INPUT_COST_PER_M  = 0.075;
const OUTPUT_COST_PER_M = 0.30;

/**
 * Records a GenAI evaluation record in MongoDB.
 * All failures are swallowed so evaluation never crashes the main AI flow.
 *
 * @param {object} data
 */
export const recordEvaluation = async (data) => {
    try {
        const {
            requestId,
            userId,
            studySessionId = null,
            operation,
            model = 'gemini-2.5-flash',
            inputTokens = 0,
            outputTokens = 0,
            totalLatencyMs = 0,
            timeToFirstTokenMs = null,
            retrievalLatencyMs = null,
            ragUsed = false,
            chunksRetrieved = 0,
            retrievalScores = [],
            status = 'success',
            error = null,
        } = data;

        const totalTokens      = inputTokens + outputTokens;
        const estimatedCostUsd = parseFloat(
            ((inputTokens / 1_000_000) * INPUT_COST_PER_M +
             (outputTokens / 1_000_000) * OUTPUT_COST_PER_M).toFixed(8)
        );

        await Evaluation.create({
            requestId,
            userId,
            studySessionId,
            operation,
            model,
            inputTokens,
            outputTokens,
            totalTokens,
            estimatedCostUsd,
            totalLatencyMs,
            timeToFirstTokenMs,
            retrievalLatencyMs,
            ragUsed,
            chunksRetrieved,
            retrievalScores,
            status,
            error,
        });
    } catch (err) {
        // Never let evaluation recording crash the main flow
        console.error('[Evaluation] Failed to record:', err.message);
    }
};

/**
 * Extracts token counts from a Gemini API response object (if available).
 * Gemini returns usageMetadata on the response.
 */
export const extractTokenCounts = (geminiResponse) => {
    const meta = geminiResponse?.usageMetadata || {};
    return {
        inputTokens:  meta.promptTokenCount     || 0,
        outputTokens: meta.candidatesTokenCount || 0,
    };
};
