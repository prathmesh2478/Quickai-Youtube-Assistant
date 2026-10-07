import { getRedisClient, isRedisReady } from '../config/redis.js';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const AI_RATE_LIMIT  = parseInt(process.env.AI_RATE_LIMIT  || '20',  10); // requests
const AI_RATE_WINDOW = parseInt(process.env.AI_RATE_WINDOW || '60',  10); // seconds

/**
 * Redis sliding-window rate limiter for AI endpoints.
 *
 * Falls back gracefully: if Redis is unavailable the request is allowed
 * through (availability > strict rate limiting when Redis is down).
 *
 * Key pattern:  ratelimit:{userId}:{route}
 * Window:       AI_RATE_WINDOW seconds
 * Limit:        AI_RATE_LIMIT requests per window
 */
export const aiRateLimit = async (req, res, next) => {
    if (!isRedisReady()) {
        // Redis offline — allow request, log warning
        console.warn('[RateLimit] Redis unavailable, bypassing rate limit for', req.path);
        return next();
    }

    const userId = req.user?.id || req.ip;
    const route  = req.path.replace(/\//g, ':');
    const key    = `ratelimit:${userId}${route}`;

    try {
        const redis = getRedisClient();
        const now   = Date.now();
        const windowMs = AI_RATE_WINDOW * 1000;
        const cutoff   = now - windowMs;

        // Sorted set: member=timestamp, score=timestamp
        // Remove entries older than the window, then add current, then count
        await redis.zremrangebyscore(key, '-inf', cutoff);
        await redis.zadd(key, now, `${now}-${Math.random()}`);
        await redis.expire(key, AI_RATE_WINDOW + 1);

        const count = await redis.zcard(key);

        if (count > AI_RATE_LIMIT) {
            return res.status(429).json({
                success: false,
                message: `Rate limit exceeded. Max ${AI_RATE_LIMIT} AI requests per ${AI_RATE_WINDOW}s. Try again shortly.`,
                retryAfter: AI_RATE_WINDOW,
            });
        }

        next();
    } catch (err) {
        console.warn('[RateLimit] Redis error, bypassing:', err.message);
        next();
    }
};

/**
 * Generic rate limiter factory — for non-AI routes.
 * @param {number} limit   max requests
 * @param {number} window  window in seconds
 */
export const createRateLimit = (limit, window) => async (req, res, next) => {
    if (!isRedisReady()) return next();

    const userId = req.user?.id || req.ip;
    const route  = req.path.replace(/\//g, ':');
    const key    = `ratelimit:${userId}${route}:${limit}`;

    try {
        const redis  = getRedisClient();
        const now    = Date.now();
        const cutoff = now - window * 1000;

        await redis.zremrangebyscore(key, '-inf', cutoff);
        await redis.zadd(key, now, `${now}-${Math.random()}`);
        await redis.expire(key, window + 1);

        const count = await redis.zcard(key);
        if (count > limit) {
            return res.status(429).json({
                success: false,
                message: `Rate limit exceeded. Max ${limit} requests per ${window}s.`,
                retryAfter: window,
            });
        }
        next();
    } catch {
        next();
    }
};
