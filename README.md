# QuickAI — Production AI EdTech Platform 🚀

QuickAI transforms YouTube videos into interactive study materials using a full production-grade AI pipeline. Built on the **MERN stack** with a **Chrome Extension (MV3)**, it now ships with **RAG**, **Redis caching & rate limiting**, **async job queues**, **streaming AI responses**, and **GenAI observability**.

---

## Architecture

```
                         QUICKAI
                            │
             ┌──────────────┴──────────────┐
             │                             │
       React Web App                Chrome Extension (MV3)
             │                             │
             └──────────────┬──────────────┘
                            │
                            ▼
                  Node.js + Express API  (:5000)
                            │
             ┌──────────────┼──────────────┐
             │              │              │
             ▼              ▼              ▼
        JWT/RBAC          Redis          MongoDB Atlas
             │              │              │
             │       ┌──────┴──────┐       │
             │       │             │       │
             │     Cache    Rate Limit     │
             │                            │
             └──────────────┬─────────────┘
                            │
                            ▼
                      AI Processing
                            │
                ┌───────────┼──────────────┐
                │           │              │
                ▼           ▼              ▼
               RAG      Gemini 2.5      BullMQ
                │        Flash           Queue
                │           │              │
         text-embedding-004 │         Background
          Vector Search     │          Workers
                │           │              │
                └───────────┼──────────────┘
                            │
                            ▼
                      AI Response
                            │
                     SSE(Server-sent-events) Streaming
                            │
                            ▼
                       Client UI
                            │
                            ▼
                  GenAI Evaluation DB
                   (Latency · Tokens · Cost · RAG)
```

---

## Feature Set

### Original Features (Preserved)
| Feature | Details |
|---|---|
| YouTube AI Tutor | Summarize, chat, generate detailed notes from any video |
| Mermaid Diagrams | Auto-generated flowcharts embedded in notes |
| AI Resume Review | PDF upload → Gemini analysis → Cloudinary storage |
| Image Generation | Gemini image model → Cloudinary |
| Background Removal | remove.bg API integration |
| Object Removal | Cloudinary AI generative fill |
| Article / Blog Title | Gemini text generation |
| Chrome Extension | In-page YouTube overlay with summarize, chat, notes |
| JWT Auth + RBAC | bcrypt passwords, 7-day tokens, plan-based access |
| Feature History | Full history across all tool types |

### New Features (This Upgrade)

**RAG (Retrieval-Augmented Generation)**
- Transcript → sentence-aware chunking (configurable size + overlap)
- Each chunk embedded via `text-embedding-004` (Google)
- Vectors stored in MongoDB (`TranscriptChunk` collection)
- On each chat message: query embedded → cosine similarity search → top-K relevant chunks retrieved
- Gemini receives grounded context — cannot hallucinate outside the transcript
- Fully scoped per-user and per-session (no data leakage between users)

**Redis Caching + Rate Limiting**
- Single `ioredis` client with graceful degradation (app works without Redis)
- Caches: transcript text, summaries, notes (configurable TTL)
- Redis sliding-window rate limiter on all AI endpoints (per-user)
- Falls back gracefully when Redis is down — never crashes the API

**Async Job Queue (BullMQ)**
- Long-running operations (notes generation, embedding) are enqueued instead of blocking HTTP
- `Job` model tracks status: `PENDING → PROCESSING → COMPLETED / FAILED`
- Idempotency key prevents duplicate jobs for same session + operation
- Exponential backoff retry (up to 3 attempts by default)
- Client polls `GET /api/jobs/:jobId` for progress

**Streaming AI Responses (SSE)**
- `POST /api/youtube/chat` now streams via Server-Sent Events
- Frontend renders tokens progressively as they arrive
- Blinking cursor during generation; stop button to interrupt
- Non-streaming fallback for Chrome Extension (plain JSON path)
- `timeToFirstToken` metric captured per request

**GenAI Evaluation + Observability**
- Every AI request creates an `Evaluation` record
- Tracks: `inputTokens`, `outputTokens`, `totalTokens`, `estimatedCostUsd`, `totalLatencyMs`, `timeToFirstTokenMs`, `retrievalLatencyMs`, `chunksRetrieved`, `retrievalScores`, `status`, `error`
- Dashboard page at `/ai/evaluations` with summary stats and request table
- `requestId` (UUID) traced across logs, RAG, Gemini, and evaluation record

---

## Project Structure

```
QuickAI/
├── client/                         # React 19 + Vite + TailwindCSS v4
│   └── src/
│       ├── api/                    # Axios instance (JWT interceptor)
│       ├── components/
│       │   ├── common/
│       │   │   └── ChatInterface.jsx  ← SSE streaming chat
│       │   ├── layout/             # Sidebar (+ AI Metrics link), NavBar, Layout
│       │   └── renderers/          # MarkdownViewer, MermaidDiagram
│       ├── pages/
│       │   ├── StudySessions.jsx   # YouTube AI Tutor
│       │   ├── EvaluationDashboard.jsx  ← NEW: GenAI metrics
│       │   └── ...                 # All other tool pages
│       └── context/AuthContext.jsx
│
├── server/                         # Node.js + Express (ESM)
│   ├── server.js                   # Entry: dotenv, Redis init, all routes, health
│   ├── .env                        # Secrets (never commit)
│   ├── .env.example                # Template for all required variables
│   └── src/
│       ├── config/
│       │   ├── db.js               # MongoDB connection
│       │   ├── gemini.js           # GoogleGenerativeAI singleton
│       │   ├── cloudinary.js       # Cloudinary SDK
│       │   ├── redis.js            ← NEW: ioredis client + cache helpers
│       │   └── queue.js            ← NEW: BullMQ Queue factory
│       ├── models/
│       │   ├── User.js
│       │   ├── StudySession.js     ← UPDATED: + transcript, embeddingsReady
│       │   ├── ChatHistory.js
│       │   ├── Creation.js         # TextContent, ImageTask, ResumeFeedback
│       │   ├── TranscriptChunk.js  ← NEW: RAG embedding chunks
│       │   ├── Job.js              ← NEW: Async job tracking
│       │   └── Evaluation.js       ← NEW: GenAI metrics
│       ├── controllers/
│       │   ├── auth.js
│       │   ├── youtube.js          ← UPDATED: RAG + SSE + eval + cache
│       │   ├── content.js
│       │   ├── image.js
│       │   ├── document.js
│       │   ├── history.js          ← FIXED: ChatHistory userId bug
│       │   ├── jobs.js             ← NEW: async job CRUD
│       │   └── evaluations.js      ← NEW: eval query API
│       ├── routes/
│       │   ├── auth.js, youtube.js, content.js, image.js, document.js, history.js
│       │   ├── jobs.js             ← NEW
│       │   └── evaluations.js      ← NEW
│       ├── services/
│       │   ├── youtube.js          # fetchTranscript()
│       │   ├── transcript.js       ← UPDATED: + chunkTranscriptForRAG()
│       │   ├── auth.js
│       │   ├── embedding.js        ← NEW: embed(), embedBatch(), cosineSimilarity()
│       │   ├── vectorStore.js      ← NEW: storeTranscriptEmbeddings(), retrieveRelevantChunks()
│       │   └── evaluation.js       ← NEW: recordEvaluation(), extractTokenCounts()
│       ├── middlewares/
│       │   ├── auth.js             # JWT protect()
│       │   ├── rateLimit.js        ← REWRITTEN: Redis sliding-window + aiRateLimit
│       │   └── upload.js           # Multer
│       └── workers/
│           └── jobWorker.js        ← NEW: BullMQ worker process
│
└── extension/                      # Chrome MV3 Extension
    └── src/
        ├── background/background.js  # Service worker, API proxy, token storage
        ├── content/content.js        # YouTube DOM overlay
        └── popup/                    # Login UI
```

---

## API Reference

### Existing Endpoints (Unchanged)
| Method | Path | Description |
|---|---|---|
| POST | `/api/auth/register` | Register |
| POST | `/api/auth/login` | Login |
| POST | `/api/youtube/summarize` | Summarize video (now + RAG + eval + cache) |
| POST | `/api/youtube/chat` | Chat (now + RAG + SSE streaming + eval) |
| POST | `/api/youtube/detailed-notes` | Notes (now async-capable) |
| GET  | `/api/youtube/transcript/:videoId` | Fetch transcript (now + cache) |
| GET  | `/api/youtube/recent-sessions` | Recent study sessions |
| POST | `/api/content/article` | Generate article |
| POST | `/api/content/blog-title` | Generate blog title |
| POST | `/api/image/generate` | Generate image |
| POST | `/api/image/remove-background` | Remove background |
| POST | `/api/image/remove-object` | Remove object |
| POST | `/api/document/review-resume` | Review resume |
| GET  | `/api/history/:type` | Feature history |

### New Endpoints
| Method | Path | Description |
|---|---|---|
| POST | `/api/jobs` | Enqueue background job |
| GET  | `/api/jobs` | List user's jobs |
| GET  | `/api/jobs/:jobId` | Poll job status |
| GET  | `/api/evaluations` | List AI evaluation records |
| GET  | `/api/evaluations/summary` | Aggregate stats for dashboard |
| GET  | `/health` | Server health check |

---

## Environment Variables

Copy `server/.env.example` to `server/.env` and fill in your values:

```env
# Core
MONGO_URI=mongodb+srv://...
JWT_SECRET=your_strong_secret
PORT=5000

# Google AI (one key covers both Gemini and embeddings)
GEMINI_API_KEY=your_gemini_api_key
EMBEDDING_MODEL=text-embedding-004

# Media
CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...
REMOVEBG_API_KEY=...

# Redis (local default; use Upstash URL in production)
REDIS_URL=redis://127.0.0.1:6379

# Job Queue
QUEUE_NAME=quickai-jobs
JOB_MAX_ATTEMPTS=3
WORKER_CONCURRENCY=2

# RAG
RAG_CHUNK_SIZE=1000
RAG_CHUNK_OVERLAP=200
RAG_TOP_K=5

# Rate Limiting (per user)
AI_RATE_LIMIT=20
AI_RATE_WINDOW=60

# Cache TTL (seconds)
CACHE_TTL=300
```

---

## How to Run

### Prerequisites
- Node.js 18+
- MongoDB Atlas cluster (or local MongoDB)
- Redis (optional — app works without it; install locally or use [Upstash](https://upstash.com) free tier)

### Terminal 1 — Backend API Server
```bash
cd server
npm install
npm run server          # nodemon (dev) — or: npm start (prod)
```

### Terminal 2 — Background Worker
```bash
cd server
npm run worker          # node src/workers/jobWorker.js
# dev mode:
npm run worker:dev      # nodemon src/workers/jobWorker.js
```
> The worker requires Redis. If Redis is unavailable, jobs are saved in MongoDB but won't be processed until Redis is restored.

### Terminal 3 — Frontend
```bash
cd client
npm install
npm run dev             # Vite dev server at http://localhost:5173
# production build:
npm run build
```

### Chrome Extension
```bash
cd extension
npm install
npm run build
```
1. Open `chrome://extensions/`
2. Enable **Developer mode**
3. Click **Load unpacked** → select `extension/dist/`
4. Visit any YouTube video, log in via the extension popup

---

## How the Chat RAG Flow Works

```
User sends message
        │
        ▼
JWT auth + Redis rate limit check
        │
        ▼
Load / create StudySession + ChatHistory
        │
        ▼
Check embeddingsReady flag on session
        │
   No embeddings?
        │
        ▼
Fetch transcript → chunkTranscriptForRAG()
→ embedBatch() → MongoDB TranscriptChunk collection
        │
        ▼
embed(query) → cosine similarity vs stored chunks
→ Top-K relevant chunks retrieved
        │
        ▼
Build grounded prompt:
  [Retrieved Context 1..K]
  + Conversation history
  + User question
        │
        ▼
gemini.startChat().sendMessageStream()
        │
        ▼
SSE: stream chunks → React renders progressively
        │
        ▼
Final response saved to ChatHistory
        │
        ▼
Evaluation record written (tokens, latency, RAG scores)
```

---

## Database Collections

| Collection | Purpose | New / Modified |
|---|---|---|
| `users` | Auth, plan, usage | Existing |
| `studysessions` | Per-video session | **+ transcript, embeddingsReady** |
| `chathistories` | Conversation messages | Existing |
| `textcontents` | Article / blog history | Existing |
| `imagetasks` | Image history | Existing |
| `resumefeedbacks` | Resume review history | Existing |
| `transcriptchunks` | RAG embedding vectors | **New** |
| `jobs` | Async job tracking | **New** |
| `evaluations` | GenAI metrics | **New** |

---

## New Dependencies

| Package | Version | Purpose |
|---|---|---|
| `bullmq` | latest | Redis-backed job queue + worker |
| `ioredis` | latest | Redis client (required by BullMQ) |
| `uuid` | latest | `requestId` generation for evaluation tracing |

All other features reuse the existing `@google/generative-ai` SDK (for embeddings too), `mongoose`, and `express`.

---

## Known Limitations

- **Vector search is brute-force cosine similarity.** MongoDB Atlas Vector Search (HNSW index) would be faster at scale. The current implementation loads all chunks for a session into memory and scores them. For sessions with <500 chunks (~500k chars of transcript) this is fast enough.
- **Worker requires Redis.** If Redis is unavailable, jobs are recorded in MongoDB with `PENDING` status but won't be processed until the worker reconnects to Redis.
- **Streaming is not supported in the Chrome Extension.** The extension background service worker uses `fetch` but the SSE reading loop is not wired there. The extension uses the non-streaming JSON fallback path (`stream: false` default for extension requests — you can pass `stream: false` explicitly).
- **MongoDB Atlas IP whitelist** must include your server's IP. The Atlas free tier blocks by default.
- **Gemini model names** (`gemini-2.5-flash`, `text-embedding-004`) are subject to Google's API versioning. Update `GEMINI_MODEL` in `youtube.js` and `EMBEDDING_MODEL` in `.env` if models are deprecated.
- **Estimated cost calculation** uses public Gemini Flash pricing at time of writing. Update `INPUT_COST_PER_M` / `OUTPUT_COST_PER_M` in `services/evaluation.js` when pricing changes.
1. Overall Architecture (Modular Monolith)

Tech Stack: MERN Stack (MongoDB, Express.js, React.js, Node.js).

Design Pattern: Layered MVC architecture separating routes, controllers, and services, making the backend highly scalable and ready for future microservice extraction.

Database: MongoDB tracks user profiles, standard generation history, complex study sessions, and stateful chat memory.

2. Security & Authentication

Custom Authentication: A built-from-scratch, stateless JWT (JSON Web Token) system combined with bcrypt for password hashing.

Cross-Origin Syncing: The authentication state is securely shared between the main React web dashboard and the Chrome Extension, allowing seamless API requests from either client.

3. Standard Web Dashboard Features

AI Tooling: Integration with Google Gemini API, Cloudinary, and Remove.bg.

Capabilities: Users can generate articles and blog titles, create AI images, remove image backgrounds/objects, and upload PDF resumes (handled via Multer) for AI-driven feedback.

4. The YouTube AI Chrome Extension (Core USP)
The extension extracts YouTube video transcripts and interfaces with the backend to provide three major features:

Summarize (Single-Shot): Sends the transcript to the backend for a quick, one-off Gemini API call to generate a brief video overview.

Conversation (Stateful Agent): Injects a chat UI onto the YouTube page. The backend uses the transcript as context and stores ongoing message history in MongoDB, allowing users to have persistent, back-and-forth Q&A sessions with the video content.

Detailed Notes (Chunking Pipeline): The backend algorithm splits long (30+ minute) video transcripts into 2-minute segments to bypass API token limits. It iterates through these chunks to generate expansive, textbook-style notes and dynamically renders Mermaid.js diagrams on the frontend to visualize complex topics.






Phase 1: Backend Architecture & Database Initialization
Step 1: Initialize the Node.js project, set up environment variables, and create your modular monolith folder structure (Routes, Controllers, Services, Middlewares).

Step 2: Connect to MongoDB Atlas and write the Mongoose schemas (User, StudySession, ChatHistory).

Step 3: Build the custom stateless JWT authentication system. This includes password hashing with bcrypt in the auth.service.js and cookie/header management.

Step 4: Set up the global error handler and the authentication middleware to protect future API routes.

Phase 2: React Dashboard & Standard AI Tools
Step 1: Initialize the React application using Vite, configure Tailwind CSS, and set up your routing architecture.

Step 2: Build the AuthContext to manage the JWT state on the frontend, ensuring users stay logged in across sessions.

Step 3: Develop the foundational UI components (Sidebar, Dashboard layout) and build the forms for the standard AI tools.

Step 4: Integrate Cloudinary and Multer for handling file uploads (PDFs and images). Connect the Google Gemini API to handle standard, single-shot content generation.

Phase 3: Core AI Business Logic (Web Environment)
Step 1: Develop the chunking algorithm (transcript.service.js) in your backend to safely pass large text inputs to the Gemini API without exceeding token limits.

Step 2: Implement the stateful conversational agent logic. Your backend needs to read the current context, query the Gemini API, and append the Q&A to the ChatHistory collection in MongoDB.

Step 3: Build the frontend renderers. Create the MarkdownViewer.jsx for clean text formatting and integrate mermaid.js to render complex diagrams dynamically from the AI's output.

Step 4: Test this entire pipeline inside your React web app using mock YouTube transcripts or large text blocks to ensure the heavy AI logic is flawless before touching the extension.

Phase 4: The Chrome Extension
Step 1: Create the extension folder structure and configure the manifest.json (Manifest V3) with the correct permissions for YouTube and local storage.

Step 2: Write the scraper.js content script to successfully navigate the YouTube DOM and extract the closed captions/transcript data.

Step 3: Implement cross-origin authentication so your background worker can securely grab the JWT from your React web dashboard, authenticating the user inside the extension.

Step 4: Inject your React-based chat UI into the YouTube page and connect it to the youtube.routes.js endpoints on your backend.

Phase 5: Polish & Deployment
Step 1: Conduct end-to-end testing. Handle edge cases like YouTube videos with disabled captions or API rate limits.

Step 2: Deploy your Node.js backend to a cloud provider (e.g., Render) and ensure your MongoDB Atlas is configured for production access.

Step 3: Deploy your Vite React frontend to a global CDN (e.g., Vercel or Netlify).

Step 4: Create high-quality architecture diagrams and write a comprehensive README.md to finalize this as a premium portfolio piece.


7M6SVK
