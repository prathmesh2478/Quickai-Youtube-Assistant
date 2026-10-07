import Evaluation from '../models/Evaluation.js';

/**
 * GET /api/evaluations
 * Returns paginated evaluation records for the authenticated user.
 */
export const getEvaluations = async (req, res) => {
    try {
        const userId  = req.user.id;
        const limit   = Math.min(parseInt(req.query.limit  || '50',  10), 200);
        const skip    = Math.max(parseInt(req.query.skip   || '0',   10), 0);

        const [evals, total] = await Promise.all([
            Evaluation.find({ userId })
                .sort({ createdAt: -1 })
                .limit(limit)
                .skip(skip)
                .select('-__v'),
            Evaluation.countDocuments({ userId }),
        ]);

        res.status(200).json({ success: true, total, evals });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * GET /api/evaluations/summary
 * Returns aggregate stats for the developer dashboard.
 */
export const getEvaluationSummary = async (req, res) => {
    try {
        const userId = req.user.id;

        const [stats] = await Evaluation.aggregate([
            { $match: { userId: { $toString: userId } } }, // string match fallback
            {
                $group: {
                    _id:                  null,
                    totalRequests:        { $sum: 1 },
                    successCount:         { $sum: { $cond: [{ $eq: ['$status', 'success'] }, 1, 0] } },
                    errorCount:           { $sum: { $cond: [{ $eq: ['$status', 'error']   }, 1, 0] } },
                    avgLatencyMs:         { $avg: '$totalLatencyMs' },
                    avgInputTokens:       { $avg: '$inputTokens' },
                    avgOutputTokens:      { $avg: '$outputTokens' },
                    totalCost:            { $sum: '$estimatedCostUsd' },
                    ragRequests:          { $sum: { $cond: ['$ragUsed', 1, 0] } },
                    avgChunksRetrieved:   { $avg: { $cond: ['$ragUsed', '$chunksRetrieved', null] } },
                    avgRetrievalLatency:  { $avg: '$retrievalLatencyMs' },
                },
            },
        ]);

        // Fallback to zeros if no records yet
        const summary = stats || {
            totalRequests: 0, successCount: 0, errorCount: 0,
            avgLatencyMs: 0, avgInputTokens: 0, avgOutputTokens: 0,
            totalCost: 0, ragRequests: 0, avgChunksRetrieved: 0, avgRetrievalLatency: 0,
        };

        res.status(200).json({ success: true, summary });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
