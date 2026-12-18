import crypto from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { redactPii } from '../privacy/PiiRedactor.js';
import { toCsv } from '../ingestion/CsvJsonParser.js';
import { classifyCandidateRelevance, computeCentroid } from '../vector/VectorStore.js';

const PIPELINE_STAGES = [
  'validate_dataset',
  'privacy_check',
  'normalize_and_embed_tickets',
  'cluster_topics',
  'embed_articles',
  'retrieve_candidate_articles',
  'evaluate_coverage',
  'audit_articles',
  'calculate_priorities',
  'persist_report',
];

export class AnalysisOrchestrator {
  constructor({
    db,
    auditService,
    promptService,
    aiProvider,
    aiRunner,
    vectorStore,
    clusteringService,
    coverageService = null,
    articleAuditService = null,
    priorityService = null,
  }) {
    this.db = db;
    this.audit = auditService;
    this.promptService = promptService;
    this.aiProvider = aiProvider;
    this.aiRunner = aiRunner;
    this.vectorStore = vectorStore;
    this.clusteringService = clusteringService;
    this.coverageService = coverageService;
    this.articleAuditService = articleAuditService;
    this.priorityService = priorityService;
    this.activePromises = new Map();
    this._recoverInterruptedRuns();
  }

  _recoverInterruptedRuns() {
    const interrupted = this.db.all(
      `SELECT id FROM analysis_runs WHERE status IN ('queued', 'running')`
    );
    if (interrupted.length === 0) return;
    this.db.transaction(() => {
      for (const r of interrupted) {
        this.db.run(
          `UPDATE analysis_runs
           SET status = 'failed',
               error_message = COALESCE(error_message, 'Analysis run was interrupted before completion. Retry to resume from the last completed stage.'),
               completed_at = datetime('now')
           WHERE id = ?`,
          [r.id]
        );
        this.db.run(
          `UPDATE analysis_stage_runs
           SET status = 'failed',
               error_message = COALESCE(error_message, 'Stage interrupted before completion.')
           WHERE analysis_run_id = ? AND status = 'running'`,
          [r.id]
        );
      }
    });
  }

  /**
   * Queues a new analysis run and starts async processing without blocking the HTTP response.
   */
  startRun({ workspace, userId, force = false }) {
    const running = this.db.get(
      `SELECT id FROM analysis_runs
       WHERE workspace_id = ? AND status IN ('queued', 'running')`,
      [workspace.id]
    );
    if (running) {
      throw new ConflictError('An analysis run is already queued or running for this workspace.');
    }

    const tickets = this.db.all(
      'SELECT * FROM support_tickets WHERE workspace_id = ? ORDER BY ticket_created_at DESC',
      [workspace.id]
    );
    if (tickets.length === 0) {
      throw new ValidationError('Import at least one support ticket before running analysis.');
    }

    const articles = this.db.all(
      'SELECT * FROM knowledge_articles WHERE workspace_id = ? ORDER BY last_updated DESC',
      [workspace.id]
    );

    const fingerprint = this._computeDatasetFingerprint(tickets, articles, workspace.settings);
    if (!force) {
      const identical = this.db.get(
        `SELECT id FROM analysis_runs
         WHERE workspace_id = ? AND dataset_fingerprint = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
        [workspace.id, fingerprint]
      );
      if (identical) {
        throw new ConflictError(
          'An identical dataset and configuration was already analyzed. Pass force=true or import new data to run again.'
        );
      }
    }

    const runId = crypto.randomUUID();
    const promptSnapshot = this.promptService.getActiveVersionSnapshot(workspace.id);
    const settings = workspace.settings || {};

    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO analysis_runs (
          id, workspace_id, triggered_by, status, ai_provider, model_name,
          configured_primary_provider, effective_provider, effective_model,
          embedding_model, similarity_threshold, priority_weights, prompt_versions_snapshot,
          dataset_fingerprint, ticket_count, article_count
        ) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          runId,
          workspace.id,
          userId,
          this.aiProvider.providerName,
          this.aiProvider.modelName,
          this.aiProvider.providerName,
          this.aiProvider.providerName,
          this.aiProvider.modelName,
          this.aiProvider.embeddingModel,
          settings.similarityThreshold ?? 0.78,
          JSON.stringify(settings.weights ?? { frequency: 0.5, severity: 0.3, recency: 0.2 }),
          JSON.stringify(promptSnapshot),
          fingerprint,
          tickets.length,
          articles.length,
        ]
      );

      PIPELINE_STAGES.forEach((stageName, idx) => {
        this.db.run(
          `INSERT INTO analysis_stage_runs (
            id, workspace_id, analysis_run_id, stage_name, stage_order, status
          ) VALUES (?, ?, ?, ?, ?, 'pending')`,
          [crypto.randomUUID(), workspace.id, runId, stageName, idx + 1]
        );
      });

      this.audit.log({
        workspaceId: workspace.id,
        actorId: userId,
        action: 'analysis_run.queued',
        entityType: 'analysis_run',
        entityId: runId,
        metadata: { ticketCount: tickets.length, articleCount: articles.length },
      });
    });

    const promise = new Promise((resolve) => {
      setImmediate(async () => {
        await this.executeRun(runId);
        resolve();
      });
    });
    this.activePromises.set(runId, promise);

    return this.getRun({ workspaceId: workspace.id, runId });
  }

  /**
   * Safe stage-preserving retry for a failed run: preserves completed stages and their persisted
   * outputs (such as embeddings, topic clusters, or coverage mappings) and resumes from the
   * earliest non-completed stage without touching any prior completed analysis runs.
   */
  retryRun({ workspace, userId, runId }) {
    const run = this.db.get(
      'SELECT * FROM analysis_runs WHERE id = ? AND workspace_id = ?',
      [runId, workspace.id]
    );
    if (!run) throw new NotFoundError('Analysis run not found.');
    if (run.status !== 'failed') {
      throw new ValidationError('Only failed analysis runs can be retried.');
    }

    if (typeof this.aiProvider?.resetCircuits === 'function') {
      this.aiProvider.resetCircuits();
    }

    const stageRows = this.db.all(
      `SELECT stage_order, stage_name, status
       FROM analysis_stage_runs
       WHERE analysis_run_id = ?
       ORDER BY stage_order ASC`,
      [runId]
    );
    const resumeStage = stageRows.find(
      (s) => s.status !== 'completed' && s.status !== 'skipped'
    );
    const resumeOrder = resumeStage ? resumeStage.stage_order : 1;

    this.db.transaction(() => {
      // Clear only derived rows downstream of the resume point
      if (resumeOrder <= 4) {
        this.db.run('DELETE FROM knowledge_gaps WHERE analysis_run_id = ?', [runId]);
        this.db.run('DELETE FROM article_mappings WHERE analysis_run_id = ?', [runId]);
        this.db.run('DELETE FROM topic_clusters WHERE analysis_run_id = ?', [runId]);
      } else if (resumeOrder <= 7) {
        this.db.run('DELETE FROM knowledge_gaps WHERE analysis_run_id = ?', [runId]);
        this.db.run('DELETE FROM article_mappings WHERE analysis_run_id = ?', [runId]);
      } else {
        this.db.run('DELETE FROM knowledge_gaps WHERE analysis_run_id = ?', [runId]);
      }

      this.db.run(
        `UPDATE analysis_runs
         SET status = 'queued', error_message = NULL, completed_at = NULL
         WHERE id = ?`,
        [runId]
      );
      this.db.run(
        `UPDATE analysis_stage_runs
         SET status = 'pending', items_processed = 0, details = '{}', error_message = NULL,
             started_at = NULL, completed_at = NULL
         WHERE analysis_run_id = ? AND stage_order >= ?`,
        [runId, resumeOrder]
      );
      this.audit.log({
        workspaceId: workspace.id,
        actorId: userId,
        action: 'analysis_run.retried',
        entityType: 'analysis_run',
        entityId: runId,
        metadata: { resumeStage: resumeStage?.stage_name || 'validate_dataset', resumeOrder },
      });
    });

    const promise = new Promise((resolve) => {
      setImmediate(async () => {
        await this.executeRun(runId);
        resolve();
      });
    });
    this.activePromises.set(runId, promise);

    return this.getRun({ workspaceId: workspace.id, runId });
  }

  _getStageRow(runId, stageName) {
    return this.db.get(
      'SELECT * FROM analysis_stage_runs WHERE analysis_run_id = ? AND stage_name = ?',
      [runId, stageName]
    );
  }

  _isStageDone(runId, stageName) {
    const row = this._getStageRow(runId, stageName);
    return row?.status === 'completed';
  }

  async _hydrateClustersFromDb({ workspaceId, runId, tickets }) {
    const ticketVecs = await this.vectorStore.ensureTicketEmbeddings({
      workspaceId,
      tickets,
      aiProvider: this.aiProvider,
    });
    const clusterRows = this.db.all(
      `SELECT * FROM topic_clusters
       WHERE workspace_id = ? AND analysis_run_id = ?
       ORDER BY ticket_frequency DESC`,
      [workspaceId, runId]
    );
    return clusterRows.map((c) => {
      const linkedTickets = this.db.all(
        `SELECT st.*
         FROM cluster_ticket_links ctl
         INNER JOIN support_tickets st ON st.id = ctl.ticket_id
         WHERE ctl.cluster_id = ?`,
        [c.id]
      );
      const vecs = linkedTickets.map((t) => ticketVecs.get(t.id)).filter(Boolean);
      return {
        id: c.id,
        topic_name: c.topic_name,
        topic_description: c.topic_description,
        representative_questions: JSON.parse(c.representative_questions || '[]'),
        relevant_keywords: JSON.parse(c.relevant_keywords || '[]'),
        ticket_frequency: c.ticket_frequency,
        confidence: c.confidence,
        is_outlier_bucket: Boolean(c.is_outlier_bucket),
        tickets: linkedTickets,
        centroid: vecs.length > 0 ? computeCentroid(vecs) : [],
      };
    });
  }

  _hydrateEvaluatedMappingsFromDb({ runId }) {
    const rows = this.db.all(
      'SELECT * FROM article_mappings WHERE analysis_run_id = ?',
      [runId]
    );
    return rows.map((m) => ({
      ...m,
      is_primary: Boolean(m.is_primary),
      validation_reasons: JSON.parse(m.validation_reasons || '[]'),
      missing_information: JSON.parse(m.missing_information || '[]'),
      supporting_evidence: JSON.parse(m.supporting_evidence || '[]'),
    }));
  }

  async waitForRun(runId) {
    const p = this.activePromises.get(runId);
    if (p) await p;
  }

  async executeRun(runId) {
    const run = this.db.get('SELECT * FROM analysis_runs WHERE id = ?', [runId]);
    if (!run) return;

    this.db.run(
      `UPDATE analysis_runs SET status = 'running', started_at = COALESCE(started_at, datetime('now')) WHERE id = ?`,
      [runId]
    );

    try {
      const workspaceId = run.workspace_id;
      let tickets = [];
      let articles = [];
      let clusters = [];
      let articleVectorMap = new Map();
      let candidateMappingsByCluster = new Map();
      let evaluatedMappings = [];
      let maintenanceFindings = [];

      // Stage 1: validate_dataset
      if (this._isStageDone(runId, 'validate_dataset')) {
        tickets = this.db.all(
          'SELECT * FROM support_tickets WHERE workspace_id = ? ORDER BY ticket_created_at DESC',
          [workspaceId]
        );
        articles = this.db.all(
          'SELECT * FROM knowledge_articles WHERE workspace_id = ? ORDER BY last_updated DESC',
          [workspaceId]
        );
      } else {
        await this._runStage(runId, 'validate_dataset', async () => {
          tickets = this.db.all(
            'SELECT * FROM support_tickets WHERE workspace_id = ? ORDER BY ticket_created_at DESC',
            [workspaceId]
          );
          articles = this.db.all(
            'SELECT * FROM knowledge_articles WHERE workspace_id = ? ORDER BY last_updated DESC',
            [workspaceId]
          );
          if (tickets.length === 0) {
            throw new Error('No support tickets available in workspace.');
          }
          return {
            itemsProcessed: tickets.length + articles.length,
            details: { ticketCount: tickets.length, articleCount: articles.length },
          };
        });
      }

      // Stage 2: privacy_check
      if (!this._isStageDone(runId, 'privacy_check')) {
        await this._runStage(runId, 'privacy_check', async () => {
          let reRedactedCount = 0;
          for (const t of tickets) {
            const check = redactPii(t.subject_redacted);
            if (check.hasPii) {
              reRedactedCount += 1;
              t.subject_redacted = check.redactedText;
              this.db.run(
                'UPDATE support_tickets SET subject_redacted = ? WHERE id = ?',
                [check.redactedText, t.id]
              );
            }
          }
          return {
            itemsProcessed: tickets.length,
            details: { verifiedClean: tickets.length - reRedactedCount, reRedactedCount },
          };
        });
      }

      // Stage 3: normalize_and_embed_tickets
      if (!this._isStageDone(runId, 'normalize_and_embed_tickets')) {
        await this._runStage(runId, 'normalize_and_embed_tickets', async () => {
          const ticketVecs = await this.vectorStore.ensureTicketEmbeddings({
            workspaceId,
            tickets,
            aiProvider: this.aiProvider,
          });
          return { itemsProcessed: ticketVecs.size, details: { model: this.aiProvider.embeddingModel } };
        });
      }

      // Stage 4: cluster_topics
      if (this._isStageDone(runId, 'cluster_topics')) {
        clusters = await this._hydrateClustersFromDb({ workspaceId, runId, tickets });
      } else {
        await this._runStage(runId, 'cluster_topics', async () => {
          clusters = await this.clusteringService.clusterTickets({
            workspaceId,
            analysisRunId: runId,
            tickets,
            similarityThreshold: run.similarity_threshold,
          });
          return {
            itemsProcessed: clusters.length,
            details: { clusterCount: clusters.length },
          };
        });
      }

      // Stage 5: embed_articles
      const activeArticles = articles.filter((a) => a.status !== 'archived');
      if (this._isStageDone(runId, 'embed_articles')) {
        articleVectorMap = await this.vectorStore.ensureArticleEmbeddings({
          workspaceId,
          articles: activeArticles,
          aiProvider: this.aiProvider,
        });
      } else {
        await this._runStage(runId, 'embed_articles', async () => {
          articleVectorMap = await this.vectorStore.ensureArticleEmbeddings({
            workspaceId,
            articles: activeArticles,
            aiProvider: this.aiProvider,
          });
          return {
            itemsProcessed: activeArticles.length,
            details: { embeddedArticles: activeArticles.length },
          };
        });
      }

      // Stage 6: retrieve_candidate_articles
      if (!this._isStageDone(runId, 'retrieve_candidate_articles') || !this._isStageDone(runId, 'evaluate_coverage')) {
        await this._runStage(runId, 'retrieve_candidate_articles', async () => {
          let totalCandidates = 0;
          for (const cluster of clusters) {
            const candidates = this.vectorStore.searchSimilarArticles({
              queryVector: cluster.centroid,
              articles: activeArticles,
              articleVectorMap,
              topK: 3,
              minScore: 0.64,
              strongMinScore: 0.72,
              weakMinScore: 0.64,
            });
            candidateMappingsByCluster.set(cluster.id, candidates);
            totalCandidates += candidates.length;
          }
          return {
            itemsProcessed: totalCandidates,
            details: { clustersWithCandidates: candidateMappingsByCluster.size },
          };
        });
      }

      // Stage 7: evaluate_coverage (Phase 4 service hook or Phase 3 candidate persistence)
      if (this.coverageService) {
        if (this._isStageDone(runId, 'evaluate_coverage')) {
          evaluatedMappings = this._hydrateEvaluatedMappingsFromDb({ runId });
        } else {
          await this._runStage(runId, 'evaluate_coverage', async () => {
            evaluatedMappings = await this.coverageService.evaluateRun({
              workspaceId,
              analysisRunId: runId,
              clusters,
              candidateMappingsByCluster,
            });
            return {
              itemsProcessed: evaluatedMappings.length,
              details: { evaluatedCount: evaluatedMappings.length },
            };
          });
        }
      } else {
        await this._markSkipped(runId, 'evaluate_coverage', 'Will run in Phase 4');
        // Still persist candidate mappings so Phase 3 inspection shows vector candidate retrieval
        this._persistCandidateMappingsOnly({
          workspaceId,
          analysisRunId: runId,
          clusters,
          candidateMappingsByCluster,
        });
      }

      // Stage 8: audit_articles (Phase 4 service hook)
      if (this.articleAuditService) {
        const auditRow = this._getStageRow(runId, 'audit_articles');
        if (auditRow?.status === 'completed') {
          const parsedDetails = JSON.parse(auditRow.details || '{}');
          if (Array.isArray(parsedDetails.findings)) {
            maintenanceFindings = parsedDetails.findings;
          } else {
            await this._runStage(runId, 'audit_articles', async () => {
              maintenanceFindings = await this.articleAuditService.auditArticles({
                workspaceId,
                analysisRunId: runId,
                articles,
              });
              return {
                itemsProcessed: maintenanceFindings.length,
                details: { findingsCount: maintenanceFindings.length, findings: maintenanceFindings },
              };
            });
          }
        } else {
          await this._runStage(runId, 'audit_articles', async () => {
            maintenanceFindings = await this.articleAuditService.auditArticles({
              workspaceId,
              analysisRunId: runId,
              articles,
            });
            return {
              itemsProcessed: maintenanceFindings.length,
              details: { findingsCount: maintenanceFindings.length, findings: maintenanceFindings },
            };
          });
        }
      } else {
        await this._markSkipped(runId, 'audit_articles', 'Will run in Phase 4');
      }

      // Stage 9: calculate_priorities (Phase 5 service hook)
      if (this.priorityService) {
        await this._runStage(runId, 'calculate_priorities', async () => {
          const weights = JSON.parse(run.priority_weights || '{}');
          const wsRow = this.db.get('SELECT settings FROM workspaces WHERE id = ?', [workspaceId]);
          const wsSettings = JSON.parse(wsRow?.settings || '{}');
          const gaps = await this.priorityService.scoreAndPersist({
            workspaceId,
            analysisRunId: runId,
            clusters,
            evaluatedMappings,
            maintenanceFindings,
            weights,
            contradictionPriorityFloor: wsSettings.contradictionPriorityFloor ?? 72,
          });
          return {
            itemsProcessed: gaps.length,
            details: { gapsCount: gaps.length },
          };
        });
      } else {
        await this._markSkipped(runId, 'calculate_priorities', 'Will run in Phase 5');
        if (maintenanceFindings.length > 0) {
          this._persistMaintenanceFindingsOnly({
            workspaceId,
            analysisRunId: runId,
            maintenanceFindings,
          });
        }
      }

      // Stage 10: persist_report
      await this._runStage(runId, 'persist_report', async () => {
        return {
          itemsProcessed: clusters.length,
          details: { completedAt: new Date().toISOString() },
        };
      });

      this._computeAndPersistRunAttribution(runId);

      this.db.run(
        `UPDATE analysis_runs
         SET status = 'completed', error_message = NULL, completed_at = datetime('now')
         WHERE id = ?`,
        [runId]
      );
    } catch (err) {
      // Failure leaves prior completed runs completely intact and records exact stage error
      this._computeAndPersistRunAttribution(runId);
      this.db.run(
        `UPDATE analysis_runs
         SET status = 'failed', error_message = ?, completed_at = datetime('now')
         WHERE id = ?`,
        [err?.message || 'Analysis pipeline failed', runId]
      );
    } finally {
      this.activePromises.delete(runId);
    }
  }

  _persistMaintenanceFindingsOnly({ workspaceId, analysisRunId, maintenanceFindings }) {
    const gapTypeMap = {
      age_based_suggestion: 'outdated_article',
      confirmed_outdated: 'outdated_article',
      potential_inconsistency: 'contradiction',
      evidence_backed_contradiction: 'contradiction',
      duplicate_overlap: 'overlap',
    };
    this.db.transaction(() => {
      for (const f of maintenanceFindings) {
        this.db.run(
          `INSERT INTO knowledge_gaps (
            id, workspace_id, analysis_run_id, cluster_id, article_id, gap_type,
            coverage_status, maintenance_category, frequency_score, severity_score, recency_score,
            priority_score, priority_reason, recommended_action, evidence, review_status
          ) VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, 0, 0, 0, 0, ?, ?, ?, 'pending')`,
          [
            crypto.randomUUID(),
            workspaceId,
            analysisRunId,
            f.primaryArticle.id,
            gapTypeMap[f.finding_type] || 'outdated_article',
            f.finding_type,
            f.summary,
            f.recommended_action,
            JSON.stringify({
              article_ids: f.article_ids,
              conflicting_passages: f.conflicting_passages,
              confidence: f.confidence,
              requires_human_review: f.requires_human_review,
            }),
          ]
        );
      }
    });
  }

  _persistCandidateMappingsOnly({ workspaceId, analysisRunId, clusters, candidateMappingsByCluster }) {
    this.db.transaction(() => {
      for (const cluster of clusters) {
        const candidates = candidateMappingsByCluster.get(cluster.id) || [];
        if (candidates.length === 0) {
          this.db.run(
            `INSERT INTO article_mappings (
              id, workspace_id, analysis_run_id, cluster_id, article_id, similarity_score,
              coverage_status, explanation, missing_information, supporting_evidence, model_confidence, is_primary
            ) VALUES (?, ?, ?, ?, NULL, 0, 'NEEDS_REVIEW', ?, '[]', '[]', 0, 1)`,
            [
              crypto.randomUUID(),
              workspaceId,
              analysisRunId,
              cluster.id,
              'No candidate KB article matched above similarity threshold (pending coverage evaluation).',
            ]
          );
          continue;
        }
        candidates.forEach((cand, idx) => {
          this.db.run(
            `INSERT INTO article_mappings (
              id, workspace_id, analysis_run_id, cluster_id, article_id, similarity_score,
              coverage_status, explanation, missing_information, supporting_evidence, model_confidence, is_primary
            ) VALUES (?, ?, ?, ?, ?, ?, 'NEEDS_REVIEW', ?, '[]', '[]', 0, ?)`,
            [
              crypto.randomUUID(),
              workspaceId,
              analysisRunId,
              cluster.id,
              cand.article.id,
              cand.similarityScore,
              `Candidate retrieved via vector similarity (${cand.similarityScore}); awaiting coverage assessment.`,
              idx === 0 ? 1 : 0,
            ]
          );
        });
      }
    });
  }

  async _runStage(runId, stageName, fn) {
    this.db.run(
      `UPDATE analysis_stage_runs
       SET status = 'running', started_at = datetime('now')
       WHERE analysis_run_id = ? AND stage_name = ?`,
      [runId, stageName]
    );
    try {
      const outcome = await fn();
      this.db.run(
        `UPDATE analysis_stage_runs
         SET status = 'completed', items_processed = ?, details = ?, completed_at = datetime('now')
         WHERE analysis_run_id = ? AND stage_name = ?`,
        [
          outcome?.itemsProcessed ?? 0,
          JSON.stringify(outcome?.details ?? {}),
          runId,
          stageName,
        ]
      );
      return outcome;
    } catch (err) {
      this.db.run(
        `UPDATE analysis_stage_runs
         SET status = 'failed', error_message = ?, completed_at = datetime('now')
         WHERE analysis_run_id = ? AND stage_name = ?`,
        [err?.message || 'Stage failed', runId, stageName]
      );
      throw err;
    }
  }

  async _markSkipped(runId, stageName, reason) {
    this.db.run(
      `UPDATE analysis_stage_runs
       SET status = 'skipped', details = ?, completed_at = datetime('now')
       WHERE analysis_run_id = ? AND stage_name = ?`,
      [JSON.stringify({ reason }), runId, stageName]
    );
  }

  _computeAndPersistRunAttribution(runId) {
    const run = this.db.get('SELECT * FROM analysis_runs WHERE id = ?', [runId]);
    if (!run) return;
    const windowStart = run.started_at || run.created_at;
    const logs = this.db.all(
      `SELECT provider_name, model_name, success, fallback_activated
       FROM ai_execution_logs
       WHERE analysis_run_id = ? AND executed_at >= ?`,
      [runId, windowStart]
    );

    const successes = logs.filter((l) => l.success === 1);
    const primarySuccesses = successes.filter((l) => l.fallback_activated === 0);
    const fallbackSuccesses = successes.filter((l) => l.fallback_activated === 1);
    const failedAttempts = logs.filter((l) => l.success === 0).length;

    const configuredPrimary = run.configured_primary_provider || run.ai_provider;
    let effectiveProvider = null;
    let effectiveModel = null;

    if (primarySuccesses.length > 0 && fallbackSuccesses.length > 0) {
      effectiveProvider = 'mixed';
      effectiveModel = [...new Set(successes.map((s) => s.model_name))].join(' + ');
    } else if (fallbackSuccesses.length > 0) {
      effectiveProvider = fallbackSuccesses[0].provider_name;
      effectiveModel = fallbackSuccesses[0].model_name;
    } else if (primarySuccesses.length > 0) {
      effectiveProvider = primarySuccesses[0].provider_name;
      effectiveModel = primarySuccesses[0].model_name;
    } else if (configuredPrimary === 'mock') {
      effectiveProvider = 'mock';
      effectiveModel = run.model_name;
    }

    this.db.run(
      `UPDATE analysis_runs
       SET configured_primary_provider = ?,
           effective_provider = ?,
           effective_model = ?,
           primary_success_count = ?,
           fallback_success_count = ?,
           failed_attempt_count = ?,
           total_successful_structured_tasks = ?,
           fallback_used = ?
       WHERE id = ?`,
      [
        configuredPrimary,
        effectiveProvider,
        effectiveModel,
        primarySuccesses.length,
        fallbackSuccesses.length,
        failedAttempts,
        successes.length,
        fallbackSuccesses.length > 0 ? 1 : 0,
        runId,
      ]
    );
  }

  _computeDatasetFingerprint(tickets, articles, settings) {
    const payload = JSON.stringify({
      ticketIds: tickets.map((t) => `${t.id}:${t.subject_normalized}`).sort(),
      articleIds: articles.map((a) => `${a.id}:${a.version_number}:${a.status}`).sort(),
      settings,
      ai: `${this.aiProvider.providerName}:${this.aiProvider.modelName}`,
    });
    return crypto.createHash('sha256').update(payload).digest('hex');
  }

  listRuns(workspaceId) {
    const runs = this.db.all(
      `SELECT ar.*, p.email AS triggered_by_email
       FROM analysis_runs ar
       LEFT JOIN profiles p ON p.id = ar.triggered_by
       WHERE ar.workspace_id = ?
       ORDER BY ar.created_at DESC`,
      [workspaceId]
    );
    return runs.map((r) => ({
      ...r,
      fallback_used: Boolean(r.fallback_used),
      configured_primary_provider: r.configured_primary_provider || r.ai_provider,
      effective_provider: r.effective_provider || r.ai_provider,
      effective_model: r.effective_model || r.model_name,
      priority_weights: JSON.parse(r.priority_weights || '{}'),
      prompt_versions_snapshot: JSON.parse(r.prompt_versions_snapshot || '{}'),
    }));
  }

  getRun({ workspaceId, runId }) {
    const run = this.db.get(
      `SELECT ar.*, p.email AS triggered_by_email
       FROM analysis_runs ar
       LEFT JOIN profiles p ON p.id = ar.triggered_by
       WHERE ar.id = ? AND ar.workspace_id = ?`,
      [runId, workspaceId]
    );
    if (!run) throw new NotFoundError('Analysis run not found.');

    const stages = this.db.all(
      `SELECT * FROM analysis_stage_runs
       WHERE analysis_run_id = ?
       ORDER BY stage_order ASC`,
      [runId]
    );

    const windowStart = run.started_at || run.created_at;
    const taskProviderBreakdown = this.db.all(
      `SELECT stage_name, provider_name, model_name, fallback_activated,
              SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS succeeded,
              SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failed,
              COALESCE(SUM(total_tokens), 0) AS total_tokens
       FROM ai_execution_logs
       WHERE analysis_run_id = ? AND executed_at >= ?
       GROUP BY stage_name, provider_name, model_name, fallback_activated
       ORDER BY stage_name, provider_name`,
      [runId, windowStart]
    );

    return {
      ...run,
      fallback_used: Boolean(run.fallback_used),
      configured_primary_provider: run.configured_primary_provider || run.ai_provider,
      effective_provider: run.effective_provider || run.ai_provider,
      effective_model: run.effective_model || run.model_name,
      priority_weights: JSON.parse(run.priority_weights || '{}'),
      prompt_versions_snapshot: JSON.parse(run.prompt_versions_snapshot || '{}'),
      taskProviderBreakdown: taskProviderBreakdown.map((b) => ({
        ...b,
        fallback_activated: Boolean(b.fallback_activated),
      })),
      stages: stages.map((s) => ({ ...s, details: JSON.parse(s.details || '{}') })),
    };
  }

  listClusters({ workspaceId, runId = null }) {
    const targetRunId =
      runId ||
      this.db.get(
        `SELECT id FROM analysis_runs
         WHERE workspace_id = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
        [workspaceId]
      )?.id;

    if (!targetRunId) return { runId: null, clusters: [] };

    const clusters = this.db.all(
      `SELECT * FROM topic_clusters
       WHERE workspace_id = ? AND analysis_run_id = ?
       ORDER BY ticket_frequency DESC`,
      [workspaceId, targetRunId]
    );

    const enriched = clusters.map((c) => {
      const tickets = this.db.all(
        `SELECT st.id, st.external_ticket_id, st.subject_redacted, st.category, st.ticket_created_at,
                st.is_demo, ctl.similarity_score
         FROM cluster_ticket_links ctl
         INNER JOIN support_tickets st ON st.id = ctl.ticket_id
         WHERE ctl.cluster_id = ?
         ORDER BY st.ticket_created_at DESC`,
        [c.id]
      );
      const mappings = this.db.all(
        `SELECT am.*, ka.external_article_id, ka.title AS article_title, ka.category AS article_category,
                ka.last_updated AS article_last_updated, ka.status AS article_status
         FROM article_mappings am
         LEFT JOIN knowledge_articles ka ON ka.id = am.article_id
         WHERE am.cluster_id = ?
         ORDER BY am.similarity_score DESC`,
        [c.id]
      );

      return {
        ...c,
        is_outlier_bucket: Boolean(c.is_outlier_bucket),
        representative_questions: JSON.parse(c.representative_questions || '[]'),
        relevant_keywords: JSON.parse(c.relevant_keywords || '[]'),
        tickets: tickets.map((t) => ({ ...t, is_demo: Boolean(t.is_demo) })),
        mappings: mappings.map((m) => ({
          ...m,
          is_primary: Boolean(m.is_primary),
          relevance_tier: m.article_id
            ? m.relevance_tier || classifyCandidateRelevance(m.similarity_score)
            : 'no_relevant_candidate',
          original_ai_status: m.original_ai_status || m.coverage_status,
          validation_reasons: JSON.parse(m.validation_reasons || '[]'),
          missing_information: JSON.parse(m.missing_information || '[]'),
          supporting_evidence: JSON.parse(m.supporting_evidence || '[]'),
        })),
      };
    });

    return { runId: targetRunId, clusters: enriched };
  }

  listMappings({ workspaceId, runId = null, coverageStatus = '' }) {
    const targetRunId =
      runId ||
      this.db.get(
        `SELECT id FROM analysis_runs
         WHERE workspace_id = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
        [workspaceId]
      )?.id;

    if (!targetRunId) return { runId: null, mappings: [] };

    const clauses = ['am.workspace_id = ?', 'am.analysis_run_id = ?'];
    const params = [workspaceId, targetRunId];
    if (coverageStatus) {
      clauses.push('am.coverage_status = ?');
      params.push(coverageStatus);
    }

    const rows = this.db.all(
      `SELECT am.*, tc.topic_name, tc.ticket_frequency, tc.representative_questions,
              ka.external_article_id, ka.title AS article_title, ka.category AS article_category,
              ka.last_updated AS article_last_updated, ka.status AS article_status
       FROM article_mappings am
       INNER JOIN topic_clusters tc ON tc.id = am.cluster_id
       LEFT JOIN knowledge_articles ka ON ka.id = am.article_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY tc.ticket_frequency DESC, am.similarity_score DESC`,
      params
    );

    return {
      runId: targetRunId,
      mappings: rows.map((r) => ({
        ...r,
        is_primary: Boolean(r.is_primary),
        relevance_tier: r.article_id
          ? r.relevance_tier || classifyCandidateRelevance(r.similarity_score)
          : 'no_relevant_candidate',
        original_ai_status: r.original_ai_status || r.coverage_status,
        validation_reasons: JSON.parse(r.validation_reasons || '[]'),
        representative_questions: JSON.parse(r.representative_questions || '[]'),
        missing_information: JSON.parse(r.missing_information || '[]'),
        supporting_evidence: JSON.parse(r.supporting_evidence || '[]'),
      })),
    };
  }

  listMaintenanceFindings({ workspaceId, runId = null, category = '' }) {
    const targetRunId =
      runId ||
      this.db.get(
        `SELECT id FROM analysis_runs
         WHERE workspace_id = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
        [workspaceId]
      )?.id;

    if (!targetRunId) return { runId: null, findings: [] };

    const clauses = [
      'kg.workspace_id = ?',
      'kg.analysis_run_id = ?',
      "kg.gap_type IN ('outdated_article', 'contradiction', 'overlap')",
    ];
    const params = [workspaceId, targetRunId];
    if (category) {
      clauses.push('kg.maintenance_category = ?');
      params.push(category);
    }

    const rows = this.db.all(
      `SELECT kg.*, ka.external_article_id, ka.title AS article_title,
              ka.last_updated AS article_last_updated, ka.category AS article_category
       FROM knowledge_gaps kg
       LEFT JOIN knowledge_articles ka ON ka.id = kg.article_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY kg.priority_score DESC, kg.created_at DESC`,
      params
    );

    const workspaceArticles = this.db.all(
      'SELECT id, external_article_id, title, last_updated, category FROM knowledge_articles WHERE workspace_id = ?',
      [workspaceId]
    );
    const articleByExtId = new Map(workspaceArticles.map((a) => [a.external_article_id, a]));

    return {
      runId: targetRunId,
      findings: rows.map((r) => {
        const parsedEv = JSON.parse(r.evidence || '{}');
        const extIds = Array.isArray(parsedEv.article_ids)
          ? parsedEv.article_ids
          : [r.external_article_id].filter(Boolean);
        const conflictingArticles = extIds.map((extId) => {
          const found = articleByExtId.get(extId);
          return found
            ? {
                id: found.id,
                external_article_id: found.external_article_id,
                title: found.title,
                last_updated: found.last_updated,
                category: found.category,
              }
            : { external_article_id: extId, title: extId, last_updated: null, category: null };
        });

        return {
          ...r,
          is_contradiction: [
            'evidence_backed_contradiction',
            'potential_inconsistency',
          ].includes(r.maintenance_category),
          conflicting_articles: conflictingArticles,
          evidence: parsedEv,
        };
      }),
    };
  }

  listKnowledgeGaps({
    workspaceId,
    runId = null,
    gapType = '',
    coverageStatus = '',
    reviewStatus = '',
    search = '',
  }) {
    const targetRunId =
      runId ||
      this.db.get(
        `SELECT id FROM analysis_runs
         WHERE workspace_id = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
        [workspaceId]
      )?.id;

    if (!targetRunId) return { runId: null, gaps: [] };

    const clauses = ['kg.workspace_id = ?', 'kg.analysis_run_id = ?'];
    const params = [workspaceId, targetRunId];

    if (gapType) {
      clauses.push('kg.gap_type = ?');
      params.push(gapType);
    }
    if (coverageStatus) {
      clauses.push('kg.coverage_status = ?');
      params.push(coverageStatus);
    }
    if (reviewStatus) {
      clauses.push('kg.review_status = ?');
      params.push(reviewStatus);
    }

    const rows = this.db.all(
      `SELECT kg.*,
              tc.topic_name, tc.topic_description, tc.ticket_frequency, tc.representative_questions,
              ka.external_article_id, ka.title AS article_title, ka.category AS article_category,
              (SELECT COUNT(*) FROM article_briefs ab WHERE ab.knowledge_gap_id = kg.id) AS brief_count
       FROM knowledge_gaps kg
       LEFT JOIN topic_clusters tc ON tc.id = kg.cluster_id
       LEFT JOIN knowledge_articles ka ON ka.id = kg.article_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY kg.priority_score DESC, kg.created_at DESC`,
      params
    );

    const formatted = rows
      .map((r) => ({
        ...r,
        representative_questions: JSON.parse(r.representative_questions || '[]'),
        evidence: JSON.parse(r.evidence || '{}'),
      }))
      .filter((r) => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          (r.topic_name || '').toLowerCase().includes(q) ||
          (r.article_title || '').toLowerCase().includes(q) ||
          (r.priority_reason || '').toLowerCase().includes(q) ||
          (r.recommended_action || '').toLowerCase().includes(q)
        );
      });

    return { runId: targetRunId, gaps: formatted };
  }

  exportKnowledgeGaps({ workspaceId, runId = null, format = 'csv' }) {
    const { runId: targetRunId, gaps } = this.listKnowledgeGaps({ workspaceId, runId });
    if (format === 'json') {
      return JSON.stringify({ runId: targetRunId, exportedAt: new Date().toISOString(), gaps }, null, 2);
    }
    if (format === 'md' || format === 'markdown') {
      const lines = [
        `# Knowledge Gap Report`,
        `Run ID: ${targetRunId || 'None'}`,
        `Exported: ${new Date().toISOString()}`,
        '',
        ...gaps.map(
          (g, idx) =>
            `## ${idx + 1}. ${g.topic_name || g.article_title || g.gap_type} (Priority: ${g.priority_score}/100)\n` +
            `- **Gap Type:** ${g.gap_type}\n` +
            `- **Coverage / Category:** ${g.coverage_status || g.maintenance_category || 'N/A'}\n` +
            `- **Ticket Frequency:** ${g.ticket_frequency || 0}\n` +
            `- **Review Status:** ${g.review_status}\n` +
            `- **Priority Reason:** ${g.priority_reason}\n` +
            `- **Recommended Action:** ${g.recommended_action}\n`
        ),
      ];
      return lines.join('\n');
    }

    const flat = gaps.map((g) => ({
      gap_id: g.id,
      topic_or_article: g.topic_name || g.article_title || g.external_article_id || '',
      gap_type: g.gap_type,
      classification: g.human_classification || g.coverage_status || g.maintenance_category || '',
      ticket_frequency: g.ticket_frequency || 0,
      matched_article: g.article_title || '',
      frequency_score: g.frequency_score,
      severity_score: g.severity_score,
      recency_score: g.recency_score,
      priority_score: g.priority_score,
      review_status: g.review_status,
      priority_reason: g.priority_reason,
      recommended_action: g.recommended_action,
    }));
    return toCsv(flat, [
      'gap_id',
      'topic_or_article',
      'gap_type',
      'classification',
      'ticket_frequency',
      'matched_article',
      'frequency_score',
      'severity_score',
      'recency_score',
      'priority_score',
      'review_status',
      'priority_reason',
      'recommended_action',
    ]);
  }

  getDashboardSummary(workspaceId) {
    const ticketCount =
      this.db.get('SELECT COUNT(*) AS c FROM support_tickets WHERE workspace_id = ?', [workspaceId])
        ?.c || 0;
    const demoTicketCount =
      this.db.get(
        'SELECT COUNT(*) AS c FROM support_tickets WHERE workspace_id = ? AND is_demo = 1',
        [workspaceId]
      )?.c || 0;
    const articleCount =
      this.db.get('SELECT COUNT(*) AS c FROM knowledge_articles WHERE workspace_id = ?', [
        workspaceId,
      ])?.c || 0;
    const demoArticleCount =
      this.db.get(
        'SELECT COUNT(*) AS c FROM knowledge_articles WHERE workspace_id = ? AND is_demo = 1',
        [workspaceId]
      )?.c || 0;
    const briefsCount =
      this.db.get('SELECT COUNT(*) AS c FROM article_briefs WHERE workspace_id = ?', [workspaceId])
        ?.c || 0;
    const publicationsCount =
      this.db.get('SELECT COUNT(*) AS c FROM article_publications WHERE workspace_id = ?', [
        workspaceId,
      ])?.c || 0;

    const latestRun = this.db.get(
      `SELECT * FROM analysis_runs
       WHERE workspace_id = ? AND status = 'completed'
       ORDER BY created_at DESC LIMIT 1`,
      [workspaceId]
    );

    if (!latestRun) {
      return {
        ticketCount,
        demoTicketCount,
        articleCount,
        demoArticleCount,
        briefsCount,
        publicationsCount,
        latestRun: null,
        clusterCount: 0,
        coverageBreakdown: { COVERED: 0, PARTIALLY_COVERED: 0, MISSING: 0, NEEDS_REVIEW: 0 },
        maintenanceCount: 0,
        pendingReviewCount: 0,
        topGaps: [],
      };
    }

    const clusterCount =
      this.db.get(
        'SELECT COUNT(*) AS c FROM topic_clusters WHERE workspace_id = ? AND analysis_run_id = ?',
        [workspaceId, latestRun.id]
      )?.c || 0;

    const covRows = this.db.all(
      `SELECT coverage_status, COUNT(*) AS c
       FROM article_mappings
       WHERE workspace_id = ? AND analysis_run_id = ? AND is_primary = 1
       GROUP BY coverage_status`,
      [workspaceId, latestRun.id]
    );
    const coverageBreakdown = { COVERED: 0, PARTIALLY_COVERED: 0, MISSING: 0, NEEDS_REVIEW: 0 };
    for (const r of covRows) {
      coverageBreakdown[r.coverage_status] = r.c;
    }

    const maintenanceCount =
      this.db.get(
        `SELECT COUNT(*) AS c FROM knowledge_gaps
         WHERE workspace_id = ? AND analysis_run_id = ?
           AND gap_type IN ('outdated_article', 'contradiction', 'overlap')`,
        [workspaceId, latestRun.id]
      )?.c || 0;

    const pendingReviewCount =
      this.db.get(
        `SELECT COUNT(*) AS c FROM knowledge_gaps
         WHERE workspace_id = ? AND analysis_run_id = ? AND review_status = 'pending'`,
        [workspaceId, latestRun.id]
      )?.c || 0;

    const { gaps } = this.listKnowledgeGaps({ workspaceId, runId: latestRun.id });

    return {
      ticketCount,
      demoTicketCount,
      articleCount,
      demoArticleCount,
      briefsCount,
      publicationsCount,
      latestRun: {
        id: latestRun.id,
        completed_at: latestRun.completed_at,
        model_name: latestRun.model_name,
        ai_provider: latestRun.ai_provider,
        configured_primary_provider: latestRun.configured_primary_provider || latestRun.ai_provider,
        effective_provider: latestRun.effective_provider || latestRun.ai_provider,
        effective_model: latestRun.effective_model || latestRun.model_name,
        primary_success_count: latestRun.primary_success_count ?? 0,
        fallback_success_count: latestRun.fallback_success_count ?? 0,
        failed_attempt_count: latestRun.failed_attempt_count ?? 0,
        total_successful_structured_tasks: latestRun.total_successful_structured_tasks ?? 0,
        fallback_used: Boolean(latestRun.fallback_used),
      },
      clusterCount,
      coverageBreakdown,
      maintenanceCount,
      pendingReviewCount,
      topGaps: gaps.slice(0, 5),
    };
  }
}
