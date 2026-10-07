import { v4 as uuidv4 } from 'uuid';
import Job from '../models/Job.js';
import StudySession from '../models/StudySession.js';
import { getJobQueue } from '../config/queue.js';

/**
 * POST /api/jobs
 * Enqueues a background job. Idempotent — duplicate requests for the same
 * session+type return the existing job without creating a new one.
 */
export const createJob = async (req, res) => {
    try {
        const userId = req.user.id;
        const { type, studySessionId } = req.body;

        const validTypes = ['GENERATE_NOTES', 'GENERATE_SUMMARY', 'PROCESS_TRANSCRIPT', 'GENERATE_EMBEDDINGS', 'GENERATE_DIAGRAM'];
        if (!validTypes.includes(type)) {
            return res.status(400).json({ success: false, message: `Invalid job type. Valid: ${validTypes.join(', ')}` });
        }

        // Verify session belongs to this user
        if (studySessionId) {
            const session = await StudySession.findOne({ _id: studySessionId, userId });
            if (!session) {
                return res.status(404).json({ success: false, message: 'Study session not found' });
            }
        }

        // Idempotency — reuse existing PENDING/PROCESSING job
        const idempotencyKey = `${userId}:${type}:${studySessionId || 'none'}`;
        const existing = await Job.findOne({
            idempotencyKey,
            status: { $in: ['PENDING', 'PROCESSING'] },
        });

        if (existing) {
            return res.status(200).json({ success: true, jobId: existing._id, status: existing.status, reused: true });
        }

        // Create MongoDB job doc
        const jobDoc = await Job.create({
            userId,
            studySessionId: studySessionId || null,
            type,
            status: 'PENDING',
            idempotencyKey,
            maxAttempts: parseInt(process.env.JOB_MAX_ATTEMPTS || '3', 10),
        });

        // Enqueue in BullMQ if available
        const queue = getJobQueue();
        if (queue) {
            const bullJob = await queue.add(type, {
                jobDocId: jobDoc._id.toString(),
                type,
                userId,
                studySessionId: studySessionId || null,
            }, {
                jobId: `${type}-${jobDoc._id}`,
            });

            await Job.findByIdAndUpdate(jobDoc._id, { bullJobId: bullJob.id });
            console.log(`[Jobs] Enqueued ${type} bull=${bullJob.id} mongo=${jobDoc._id}`);
        } else {
            console.warn('[Jobs] BullMQ unavailable — job saved but not enqueued');
        }

        res.status(201).json({ success: true, jobId: jobDoc._id, status: 'PENDING' });
    } catch (error) {
        console.error('[Jobs] createJob error:', error.message);
        res.status(500).json({ success: false, message: error.message || 'Failed to create job' });
    }
};

/**
 * GET /api/jobs/:jobId
 * Returns job status. User can only see their own jobs.
 */
export const getJobStatus = async (req, res) => {
    try {
        const userId = req.user.id;
        const { jobId } = req.params;

        const job = await Job.findOne({ _id: jobId, userId }).select('-__v');
        if (!job) {
            return res.status(404).json({ success: false, message: 'Job not found' });
        }

        res.status(200).json({ success: true, job });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * GET /api/jobs
 * Returns recent jobs for the authenticated user.
 */
export const listJobs = async (req, res) => {
    try {
        const userId = req.user.id;
        const limit  = Math.min(parseInt(req.query.limit || '20', 10), 100);

        const jobs = await Job.find({ userId })
            .sort({ createdAt: -1 })
            .limit(limit)
            .select('-__v');

        res.status(200).json({ success: true, jobs });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
