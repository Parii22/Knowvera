# System Architecture — Knowledge Gap Detector

## 1. High-Level Architecture

```mermaid
flowchart LR
    UI["React 18 + Vite + Tailwind (15 Pages)"] -->|Bearer JWT + X-Workspace-Id| API["Express.js REST API"]

    subgraph Services ["Modular Backend Services"]
        Auth["AuthProvider (LocalAuth / SupabaseAuth)"]
        WS["WorkspaceService + AuditService"]
        Ingest["Ingestion & PII Redaction + Connectors"]
        Orch["AnalysisOrchestrator (Async Stage Runner)"]
        Cluster["ClusteringService (Cosine + Prompt 1)"]
        Eval["Coverage & Audit Services (Prompts 2 & 3)"]
        Prio["PriorityScoringService & BriefService (Prompt 4)"]
        Metrics["RepeatTicketService"]
    end

    API --> Auth
    API --> WS
    API --> Ingest
    API --> Orch
    API --> Prio
    API --> Metrics

    Orch --> Cluster
    Orch --> Eval
    Orch --> Prio

    Cluster --> AI["AIProviderManager (Gemini Primary + Groq Fallback / MockAI)"]
    Eval --> AI
    Prio --> AI

    Cluster --> Vec["VectorStore (SqliteVectorStore / PgVectorStore)"]
    Metrics --> Vec

    Services --> DB["Database Adapter (SqliteAdapter / SupabaseAdapter)"]
```

## 2. Core Abstractions & Design Decisions

1. **Database Abstraction & Idempotent Migrations (`backend/src/db/`)**:
   - Core tables, `ai_execution_logs`, and `cluster_merge_suggestions` are defined symmetrically in `backend/src/db/sqlite/schema.sql` and `supabase/migrations/001`–`004`.
   - `SqliteAdapter` executes idempotent column/backfill migrations on startup so legacy SQLite databases upgrade cleanly without touching historical analysis runs.
   - Relational tables (`topic_clusters`, `cluster_ticket_links`, `cluster_merge_suggestions`, `article_mappings`, `knowledge_gaps`, `review_decisions`, `article_briefs`, `article_publications`, `ticket_metrics`, `prompt_versions`, `audit_logs`) store structured queryable records.
2. **Multi-Provider Orchestration & Run Attribution (`backend/src/services/ai/`)**:
   - `AIProviderManager` manages primary selection (`gemini`), automatic fallback (`groq`), per-provider FIFO request queueing, `Retry-After` cooldowns, daily quota circuit detection (`quotaCooldownMs`), `max_tokens` enforcement, rolling 60s token tracking, and `ai_execution_logs` telemetry.
   - `AnalysisOrchestrator._computeAndPersistRunAttribution` derives `configured_primary_provider`, `effective_provider` (`gemini`, `groq`, `mixed`, or `mock`), `effective_model`, and per-task success/failure counts directly from `ai_execution_logs`.
3. **Semantic Clustering & Human-Controlled Merge Workflow (`backend/src/services/clustering/`)**:
   - Embeddings are computed over redacted ticket subjects and cached per `(ticket_id, model_name)`.
   - Cosine similarity graph connected components are refined via centroid cohesion checks (`threshold - 0.15`) to prevent single-link chaining across unrelated intents.
   - `ClusterMergeService` detects duplicate candidate pairs (e.g., VAT/tax document downloads or cross-platform notification crashes) and requires explicit human approval before consolidating tickets into a `merged_target` cluster while keeping originals preserved as `merged_source` with full audit history.
4. **Retrieval Thresholds, Coverage & Maintenance Guardrails (`backend/src/services/analysis/` & `VectorStore.js`)**:
   - `classifyCandidateRelevance` distinguishes `strong_candidate` (`>= 0.72`), `weak_candidate` (`0.64–0.7199`), and `no_relevant_candidate` (`< 0.64`); Stage 6 enforces `minScore = 0.64` so unrelated top-1 neighbors are excluded from Prompt 2.
   - `CoverageEvaluationService` preserves `original_ai_status` and `validation_reasons`, escalating weak-candidate `COVERED` claims, ungrounded evidence, or `PARTIALLY_COVERED` responses with empty `missing_information` to `NEEDS_REVIEW`.
   - Prompt 3 (`contradiction_staleness`) explicitly separates `age_based_suggestion` from `evidence_backed_contradiction` and never auto-edits or auto-deletes articles.
5. **Priority Formula & Contradiction Risk Weighting (`PriorityScoringService.js`)**:
   - Coverage gaps use `Priority Score = (wF × Frequency Score) + (wS × Gap Severity) + (wR × Recency Score)` (default `0.50 / 0.30 / 0.20`).
   - Confirmed contradictions/inconsistencies apply a workspace-configurable `contradictionPriorityFloor` (default `72`) so policy conflicts surface above low-frequency gaps and `age_based_suggestion` records (`19.00`).
6. **Connector Extensibility (`backend/src/services/ingestion/connectors/ConnectorRegistry.js`)**:
   - `CsvJsonConnector` is active; `ZendeskConnector`, `FreshdeskConnector`, and `IntercomConnector` expose standardized contracts awaiting authorized API credentials (no scraping).
