import { Redis } from 'ioredis';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

let redisClient = null;
let isRedisAvailable = false;

/**
 * Returns the shared Redis client (singleton).
 * If Redis is unavailable the app continues without it.
 */
export const getRedisClient = () => {
    if (redisClient) return redisClient;

    const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

    redisClient = new Redis(url, {
        maxRetriesPerRequest: null, // required by BullMQ
        enableReadyCheck: false,
        lazyConnect: true,
        connectTimeout: 5000,
        retryStrategy: (times) => {
            if (times > 5) {
                console.warn('⚠️  Redis: max retry attempts reached — running without cache/queue');
                return null; // stop retrying
            }
            return Math.min(times * 500, 3000);
        },
    });

    redisClient.on('connect', () => {
        isRedisAvailable = true;
        console.log('✅ Redis connected');
    });

    redisClient.on('ready', () => { isRedisAvailable = true; });

    redisClient.on('error', (err) => {
        if (isRedisAvailable) {
            console.error('❌ Redis error:', err.message);
        }
        isRedisAvailable = false;
    });

    redisClient.on('close', () => { isRedisAvailable = false; });

    // Non-blocking connect
    redisClient.connect().catch(() => {
        console.warn('⚠️  Redis unavailable — cache, rate-limiting and queue will be skipped');
    });

    return redisClient;
};

/** True only when Redis is connected and ready */
export const isRedisReady = () => isRedisAvailable;

/**
 * Safe SET with TTL.  No-op if Redis is unavailable.
 */
export const cacheSet = async (key, value, ttlSeconds = 300) => {
    if (!isRedisAvailable) return;
    try {
        await redisClient.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
        console.warn('Redis SET failed:', err.message);
    }
};

/**
 * Safe GET.  Returns null if Redis is unavailable or key is missing.
 */
export const cacheGet = async (key) => {
    if (!isRedisAvailable) return null;
    try {
        const raw = await redisClient.get(key);
        return raw ? JSON.parse(raw) : null;
    } catch (err) {
        console.warn('Redis GET failed:', err.message);
        return null;
    }
};

/**
 * Safe DEL.  No-op if Redis is unavailable.
 */
export const cacheDel = async (key) => {
    if (!isRedisAvailable) return;
    try {
        await redisClient.del(key);
    } catch (err) {
        console.warn('Redis DEL failed:', err.message);
    }
};
