import dotenv from 'dotenv';
dotenv.config({ quiet: true });

import dns from 'node:dns';

dns.setServers(['8.8.8.8', '8.8.4.4']);



import express from 'express';
import cors from 'cors';
import { connectDB } from './src/config/db.js';
import { getRedisClient } from './src/config/redis.js';

// Route Imports
import authRoutes        from './src/routes/auth.js';
import contentRoutes     from './src/routes/content.js';
import imageRoutes       from './src/routes/image.js';
import documentRoutes    from './src/routes/document.js';
import youtubeRoutes     from './src/routes/youtube.js';
import historyRoutes     from './src/routes/history.js';
import jobRoutes         from './src/routes/jobs.js';
import evaluationRoutes  from './src/routes/evaluations.js';

// Connect to MongoDB
connectDB();

// Start Redis (non-blocking — app works without it)
getRedisClient();

const app = express();

app.use(cors({
    origin: function (origin, callback) {
        if (!origin) return callback(null, true);
        if (origin.startsWith('chrome-extension://') || origin.startsWith('http://localhost')) {
            return callback(null, true);
        }
        callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }));

// Mount Routes
app.use('/api/auth',        authRoutes);
app.use('/api/content',     contentRoutes);
app.use('/api/image',       imageRoutes);
app.use('/api/document',    documentRoutes);
app.use('/api/youtube',     youtubeRoutes);
app.use('/api/history',     historyRoutes);
app.use('/api/jobs',        jobRoutes);
app.use('/api/evaluations', evaluationRoutes);

// Global error handler
app.use((err, req, res, next) => {
    console.error('[Server Error]', err.stack);
    res.status(500).json({ success: false, message: 'Internal server error' });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
