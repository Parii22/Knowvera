# Privacy, Security & Human-Validation Checklist

> **Important Disclaimer:** Implementing technical privacy and security controls does **not** by itself certify or establish legal compliance with GDPR, CCPA, HIPAA, SOC 2, or any other regulatory framework. Organizations must conduct independent legal and compliance reviews.

---

## 1. Privacy & Security Controls Checklist

- [x] **Backend-Only AI & Privileged Keys:** `GEMINI_API_KEY` and `SUPABASE_SERVICE_ROLE_KEY` exist only on the server. Frontend `VITE_*` configuration never receives secret keys.
- [x] **Workspace Isolation & Row Level Security:**
  - Every business table carries `workspace_id` and is guarded by `requireWorkspace()` middleware in Express.
  - `supabase/migrations/001_initial_schema.sql` enables RLS on all 21 core tables via `is_workspace_member(workspace_id)`.
- [x] **Subject-Only Default Ingestion:** Full conversation body columns (`body`, `description`, `conversation`, `messages`, `transcript`, `full_text`) are automatically stripped during CSV/JSON parsing and logged in `privacy_summary.strippedBodyColumns`.
- [x] **PII Detection & Redaction Before AI Processing:**
  - `PiiRedactor.js` detects and replaces emails, phone numbers, SSNs, payment card numbers, and IPv4 addresses prior to persistence and AI calls.
  - Pre-import preview shows redacted text and allows toggling `rejectSensitiveRows` or excluding individual rows.
  - Stage 2 (`privacy_check`) re-verifies redacted subjects before generating embeddings or calling external AI models.
- [x] **Upload Validation:** File types (`.csv`, `.json`) and sizes (`MAX_UPLOAD_FILE_BYTES`, default 5 MB) are enforced via Multer and parser validation.
- [x] **No Sensitive Content in Logs:** Global error handler logs concise messages without dumping ticket subjects or API credentials.
- [x] **Configurable Retention Policy:** Workspace settings store `retentionDays` (7–3650 days).
- [x] **Audit Trail:** Workspace changes, imports, analysis runs, prompt updates, human reviews, brief approvals, and publications are logged in `audit_logs`.

---

## 2. Human-Validation Checklist

1. **Pre-Import Privacy Review:** Inspect `Valid Rows` and `PII Flags` on the Support Ticket Imports page; reject or exclude any sensitive rows before clicking Confirm & Import.
2. **Cluster & Outlier Verification:** Inspect `Ambiguous / Miscellaneous Inquiries` and low-confidence clusters in Topic Clusters.
3. **Coverage Verification:** Review `NEEDS_REVIEW` and `PARTIALLY_COVERED` mappings in Article Mapping Details; remember high vector similarity alone does not prove coverage.
4. **Outdated & Contradiction Audit:** Confirm `age_based_suggestion` vs `evidence_backed_contradiction` in Outdated & Contradictory Articles before editing any KB article.
5. **Human Authority Over Gaps:** Approve, reject, or reclassify findings in Human Review Queue; AI classifications remain preserved alongside human overrides.
6. **Brief Policy Completion:** Replace every `NEEDS_HUMAN_INPUT` marker in the Article Brief Editor with verified company policies, pricing, SLAs, or refund timelines before approving.
7. **Post-Publication Caveats:** Interpret Repeat-Ticket Tracking metrics with equal time windows and non-causal awareness (`is_complete_window` and sample size).
