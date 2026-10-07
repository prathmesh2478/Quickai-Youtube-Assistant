import { Queue } from 'bullmq';
import { getRedisClient, isRedisReady } from './redis.js';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

export const QUEUE_NAME = process.env.QUEUE_NAME || 'quickai-jobs';

let jobQueue = null;

/**
 * Returns the shared BullMQ Queue instance.
 * Returns null if Redis is unavailable so callers can handle gracefully.
 */
export const getJobQueue = () => {
    if (jobQueue) return jobQueue;
    if (!isRedisReady()) return null;

    try {
        jobQueue = new Queue(QUEUE_NAME, {
            connection: getRedisClient(),
            defaultJobOptions: {
                attempts: parseInt(process.env.JOB_MAX_ATTEMPTS || '3', 10),
                backoff: {
                    type: 'exponential',
                    delay: 2000,
                },
                removeOnComplete: { count: 100 },
                removeOnFail:    { count: 50  },
            },
        });

        jobQueue.on('error', (err) => {
            console.error('Queue error:', err.message);
        });

        console.log(`✅ BullMQ queue "${QUEUE_NAME}" ready`);
    } catch (err) {
        console.warn('⚠️  BullMQ queue unavailable:', err.message);
        return null;
    }

    return jobQueue;
};
