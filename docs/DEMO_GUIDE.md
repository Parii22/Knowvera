# Demonstration Guide (Case Study 179)

All sample data in `data/demo/` is synthetic and clearly labeled `DEMO DATA`.

## Option A: Automated Demo Seed (CLI)
```bash
npm run seed:demo
```
This script:
1. Creates (or resets) the demo user `demo@kgd.local` / `DemoPassword123!` and `Demo Customer Support Workspace [DEMO DATA]`.
2. Passes `data/demo/demo_tickets_initial.csv` (110 tickets) and `data/demo/demo_kb_articles.csv` (22 articles) through the **real** ingestion, validation, PII redaction, and `AnalysisOrchestrator` pipeline.
3. Never injects pre-fabricated analysis results.

## Option B: Full Interactive Walkthrough in Browser
1. Start backend (`npm run dev:backend`) and frontend (`npm run dev:frontend`), then open `http://localhost:5173`.
2. **Register / Sign In** and **Create Workspace** (e.g., `Product Support Demo`).
3. **Support Ticket Imports:** Upload `data/demo/demo_tickets_initial.csv`.
   - Observe 110 valid rows, automatic redaction of synthetic PII (`demo.user@example.test` and `+1-555-019-2834`), and the privacy notice. Click **Confirm & Import**.
4. **Knowledge Base Imports:** Upload `data/demo/demo_kb_articles.csv` (22 articles) and click **Import**.
5. **Analysis Runs:** Click **Run Analysis**, inspect the 10 pipeline stages, and check the **AI Provider Attribution** panel (`configured_primary_provider`, `effective_provider`, `effective_model`, and per-stage `taskProviderBreakdown`).
6. **Topic Clusters & Human Merge Review:** Inspect grouped topics and review any **Human-Controlled Cluster Merge Suggestions** (e.g., `Download VAT Invoice PDF + Tax Statement Download`, or cross-OS mobile notification crash clusters). Either approve with a consolidated title (preserving original records) or reject to keep intents separate.
7. **Article Mapping Details:** Filter by `COVERED`, `PARTIALLY_COVERED`, `MISSING`, and `NEEDS_REVIEW`; inspect candidate **Relevance Tier** badges (`strong_candidate >= 0.72`, `weak_candidate 0.64-0.71`, `no_relevant_candidate < 0.64`), verbatim excerpts, and any `validation_reasons` notes.
8. **Outdated & Contradictory Articles:** Review conflicting article titles (`DEMO-KB-07 vs. DEMO-KB-08` and `DEMO-KB-09 vs. DEMO-KB-10`) highlighted as `evidence_backed_contradiction` with configurable priority floor (`contradictionPriorityFloor` in Settings), separate from `age_based_suggestion` (`DEMO-KB-03`).
9. **Knowledge Gap Report:** Inspect ranked priority scores (`0.50 × Frequency + 0.30 × Severity + 0.20 × Recency`) and export CSV/Markdown/JSON.
10. **Human Review Queue:** Select the top `Webhook 429` gap, add a comment, and click **Approve Gap**.
11. **Article Briefs:** Click **Generate Brief** from the gap report, inspect `NEEDS_HUMAN_INPUT` markers, edit the title if desired, click **Approve**, then click **Record Publication** (or set publication date to `2026-11-15` via API/UI).
12. **Repeat-Ticket Tracking:**
    - Go to **Support Ticket Imports** and upload `data/demo/demo_tickets_post_publication.csv` (10 post-publication tickets dated `2026-11-17` to `2026-12-03`).
    - Go to **Performance Tracking** and click **Measure Before / After** to view comparable-window counts, percentage reduction, trend bars, and the non-causal caveat note.
