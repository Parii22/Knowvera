# REST API Documentation

All workspace-scoped endpoints require:
- `Authorization: Bearer <token>`
- `X-Workspace-Id: <workspace-uuid>` (unless workspace ID is in route path)

## Health & Auth
- `GET /api/health` — Returns active providers (`dbProvider`, `authProvider`, `aiProvider`, `vectorStore`).
- `GET /api/auth/config` — Returns active auth provider.
- `POST /api/auth/register` — Body: `{ email, password, fullName }`.
- `POST /api/auth/login` — Body: `{ email, password }`.
- `POST /api/auth/logout`
- `GET /api/auth/me` — Returns authenticated user profile.

## Workspaces & Settings
- `GET /api/workspaces` — List workspaces for current user.
- `POST /api/workspaces` — Create workspace `{ name, description }`.
- `GET /api/workspaces/:workspaceId` — Get workspace details & settings.
- `PATCH /api/workspaces/:workspaceId` — Update name, description, `settings` (`similarityThreshold`, `weights`, `retentionDays`, `contradictionPriorityFloor`). Owner/Admin only.
- `GET /api/workspaces/:workspaceId/members` — List members.
- `POST /api/workspaces/:workspaceId/members` — Add registered user `{ email, role }`.
- `GET /api/workspaces/:workspaceId/audit-logs` — List workspace audit trail.

## Support Ticket Ingestion
- `GET /api/tickets/template` — Download sample CSV template.
- `POST /api/tickets/preview` — Multipart `file` or JSON `{ records, rejectSensitiveRows, excludedTicketIds }`. Returns counts, redacted preview, stripped body columns, and rejected rows.
- `POST /api/tickets/import` — Commits validated, PII-redacted ticket subjects to database.
- `GET /api/tickets/imports` — List import batches & privacy summaries.
- `GET /api/tickets/imports/:importId/rejected.csv` — Download rejected rows with error reasons.
- `GET /api/tickets` — Search & paginate stored anonymized tickets (`?search=&category=&page=&pageSize=`).

## Knowledge Base Articles
- `GET /api/articles/template` — Download KB CSV template.
- `GET /api/articles/connectors` — List connector statuses (`csv_json`, `zendesk`, `freshdesk`, `intercom`).
- `POST /api/articles/preview` — Preview CSV/JSON KB import.
- `POST /api/articles/import` — Commit KB import.
- `GET /api/articles/imports` — Import history.
- `GET /api/articles/imports/:importId/rejected.csv` — Rejected rows CSV.
- `GET /api/articles` — List/search/filter articles (`?search=&status=&category=&page=&pageSize=`).
- `GET /api/articles/:id` — Single article with `change_history`.
- `POST /api/articles` — Create manual article.
- `PATCH /api/articles/:id` — Update article (increments `version_number`, appends `change_history`).
- `DELETE /api/articles/:id` — Delete article (Owner/Admin).

## Analysis Pipeline, Clusters, Mappings & Gaps
- `GET /api/analysis/ai-health` — Per-provider health, circuit breaker states, rolling 60s token counts, and recent `ai_execution_logs`.
- `GET /api/analysis/dashboard` — Live workspace summary counts, coverage breakdown, top 5 gaps, and `latestRun` attribution (`effective_provider`, `effective_model`, `fallback_used`).
- `GET /api/analysis/runs` — List analysis runs with accurate `configured_primary_provider`, `effective_provider`, `effective_model`, and task counts.
- `POST /api/analysis/runs` — Queue async run (`202 Accepted`). Body: `{ force?: boolean }`.
- `GET /api/analysis/runs/:runId` — Detailed run status, provider task breakdown (`taskProviderBreakdown`), and all 10 `analysis_stage_runs`.
- `POST /api/analysis/runs/:runId/retry` — Safely retry a failed run.
- `GET /api/analysis/clusters` — Topic clusters with linked anonymized tickets, candidate articles, `merge_status`, and validation metadata (`?runId=`).
- `GET /api/analysis/cluster-merges` — Detect/list human-controlled cluster merge suggestions with sample tickets and counts (`?runId=`).
- `POST /api/analysis/cluster-merges/:suggestionId/decision` — Approve or reject a cluster merge `{ decision: "approved" | "rejected", comment?, mergedTopicName? }` (Owner/Admin/Reviewer).
- `GET /api/analysis/mappings` — Evaluated article mappings with `relevance_tier`, `original_ai_status`, and `validation_reasons` (`?runId=&coverageStatus=`).
- `GET /api/analysis/maintenance` — Outdated, contradictory, and overlapping article findings with `conflicting_articles` titles and risk-weighted `priority_score` (`?runId=&category=`).
- `GET /api/analysis/gaps` — Ranked knowledge gaps (`?runId=&gapType=&coverageStatus=&reviewStatus=&search=`).
- `GET /api/analysis/gaps/export` — Export gap report (`?format=csv|markdown|json`).

## Article Briefs
- `GET /api/briefs` — List generated briefs (`?status=`).
- `POST /api/briefs/generate` — Generate grounded draft brief `{ knowledgeGapId }`.
- `GET /api/briefs/:briefId` — Get brief details.
- `PATCH /api/briefs/:briefId` — Edit draft brief fields.
- `POST /api/briefs/:briefId/decide` — `{ decision: "approved" | "rejected" }` (Owner/Admin/Reviewer).
- `GET /api/briefs/:briefId/export.md` — Export Markdown brief.

## Human Review & Publication Tracking
- `GET /api/reviews/gaps/:gapId` — Full evidence view (tickets, mappings, briefs, decision history).
- `POST /api/reviews/gaps/:gapId/decisions` — Record `{ decision, updatedClassification, comments }`.
- `GET /api/reviews/publications` — List recorded article publications.
- `POST /api/reviews/publications` — Record publication `{ briefId, articleId, clusterId, title, publishedAt, notes }`. Requires approved brief when `briefId` is supplied.

## Repeat-Ticket Performance Metrics
- `GET /api/metrics` — List computed before/after metric snapshots.
- `POST /api/metrics/compute` — Compute before/after ticket volume comparison `{ windowDays, similarityThreshold }`.

## Prompt Management
- `GET /api/prompts` — List global & workspace prompt versions.
- `POST /api/prompts/:promptKey/versions` — Create and activate a custom workspace version (Owner/Admin).
- `POST /api/prompts/:promptKey/test` — Test prompt independently against custom `{ payload }`.
