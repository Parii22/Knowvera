# Knowledge Gap Detector (Case Study 179)

Production-oriented full-stack application that analyzes anonymized customer support ticket subjects against existing knowledge-base documentation to detect missing coverage, partial coverage, outdated articles, contradictory policies, prioritized content gaps, grounded article briefs, human review decisions, and post-publication repeat-ticket trends.

## Tech Stack

- **Frontend:** React 18, Vite, React Router, Tailwind CSS (`frontend/`)
- **Backend:** Node.js, Express.js, Zod, csv-parse, Multer (`backend/`)
- **Database:**
  - Local persistent mode (default): **SQLite** via Node built-in `node:sqlite` behind a database abstraction layer (`DB_PROVIDER=sqlite`)
  - Production target: **Supabase PostgreSQL + pgvector + Row Level Security** (`supabase/migrations/001_initial_schema.sql` through `004_phase13_trustworthiness.sql`)
- **Authentication:** Modular `AuthProvider` (`AUTH_PROVIDER=local` JWT + scrypt hashing, or `AUTH_PROVIDER=supabase` via Supabase Auth)
- **AI & Vector Search:** Centralized `AIProviderManager` (`AI_PROVIDER=gemini` primary using `@google/genai`, `AI_FALLBACK_PROVIDER=groq` automatic fallback, or `AI_PROVIDER=mock` deterministic engine) and `VectorStore` (`sqlite` cosine similarity or `pgvector`) with run-level effective provider attribution, retrieval relevance thresholds (`>= 0.72` strong / `>= 0.64` weak / `< 0.64` excluded), semantic guardrails, human-approved cluster merges, and risk-weighted contradiction prioritization.

---

## Quick Start (Local Mode — Zero External Credentials Needed)

### 1. Prerequisites
- Node.js `>= 22` (tested on Node `v25.5.0` with native `node:sqlite`)
- npm `>= 10`

### 2. Configure Environment
```bash
cp .env.example .env
```
By default, `.env.example` uses:
- `DB_PROVIDER=sqlite`
- `AUTH_PROVIDER=local`
- `AI_PROVIDER=mock`
- `VECTOR_STORE=sqlite`

### 3. Install Dependencies
```bash
npm --prefix backend install
npm --prefix frontend install
```

### 4. Seed Demonstration Dataset (Optional)
Runs the real 110-ticket + 22-article `DEMO DATA` CSVs through the actual ingestion and analysis pipeline:
```bash
npm run seed:demo
```
Printed credentials:
- Email: `demo@kgd.local`
- Password: `DemoPassword123!`

### 5. Run Backend & Frontend
Terminal 1:
```bash
npm run dev:backend
```
Terminal 2:
```bash
npm run dev:frontend
```
Open `http://localhost:5173`.

### 6. Run All Automated Tests & Production Build
```bash
npm test
npm run build:frontend
```

---

## Switching to Supabase PostgreSQL & Google Gemini

1. Create a Supabase project and execute all migrations in `supabase/migrations/` in order (`001_initial_schema.sql` through `004_phase13_trustworthiness.sql`) in the SQL Editor (enables `pgvector`, creates core + telemetry + cluster-merge tables, and applies workspace-scoped RLS policies). For SQLite local mode, idempotent schema migrations run automatically on startup without altering historical data.
2. Obtain Google Gemini and optional Groq API keys.
3. Update `.env` (never commit real secrets or put service-role or API keys in `VITE_*` variables):
   ```env
   DB_PROVIDER=supabase
   AUTH_PROVIDER=supabase
   VECTOR_STORE=pgvector
   SUPABASE_URL=https://your-project.supabase.co
   SUPABASE_ANON_KEY=your-anon-key
   SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

   AI_PROVIDER=gemini
   AI_FALLBACK_PROVIDER=groq
   GEMINI_API_KEY=your-gemini-api-key
   GEMINI_MODEL=gemini-3-flash-preview
   GEMINI_EMBEDDING_MODEL=gemini-embedding-001
   GROQ_API_KEY=your-groq-api-key
   GROQ_MODEL=qwen/qwen3.8-27b

   VITE_AUTH_PROVIDER=supabase
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_ANON_KEY=your-anon-key
   ```

---

## Documentation Index

- [Architecture Documentation](docs/ARCHITECTURE.md)
- [REST API Reference](docs/API.md)
- [Privacy, Security & Human-Validation Checklist](docs/PRIVACY_AND_VALIDATION.md)
- [Demonstration Guide](docs/DEMO_GUIDE.md)
