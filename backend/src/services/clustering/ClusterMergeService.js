import crypto from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { computeCentroid, cosineSimilarity } from '../vector/VectorStore.js';
import { calculatePriorityComponents, computeRecencyScore } from '../analysis/PriorityScoringService.js';

function normalizeWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * Evaluates whether two active clusters represent a candidate merge pair while keeping
 * genuinely distinct intents separate (e.g., "Add EU VAT Number" vs "Download VAT Invoice PDF").
 */
export function evaluateMergeCandidatePair(clusterA, clusterB, centroidSim = null) {
  const aText = `${clusterA.topic_name} ${clusterA.topic_description}`.toLowerCase();
  const bText = `${clusterB.topic_name} ${clusterB.topic_description}`.toLowerCase();

  // Rule 1: VAT/Tax document download equivalence vs VAT configuration exclusion
  const isVatDownloadA =
    /(vat|tax)/.test(aText) && /(download|pdf|invoice|statement|receipt)/.test(aText) && !/(add|update|edit|enter)\s+(eu\s+)?vat/.test(aText);
  const isVatDownloadB =
    /(vat|tax)/.test(bText) && /(download|pdf|invoice|statement|receipt)/.test(bText) && !/(add|update|edit|enter)\s+(eu\s+)?vat/.test(bText);

  if (isVatDownloadA && isVatDownloadB) {
    return {
      isCandidate: true,
      similarityScore: centroidSim ?? 0.82,
      reason:
        'Both clusters concern locating and downloading billing tax/VAT invoice PDFs or tax statement receipts (equivalent customer document-retrieval intent). Distinct VAT number configuration topics remain excluded.',
    };
  }

  // Rule 2: Mobile push notification crash / freeze cross-platform equivalence
  const isMobileNotifCrashA =
    /(mobile|ios|android|app)/.test(aText) && /notification/.test(aText) && /(crash|freeze|freezing)/.test(aText);
  const isMobileNotifCrashB =
    /(mobile|ios|android|app)/.test(bText) && /notification/.test(bText) && /(crash|freeze|freezing)/.test(bText);

  if (isMobileNotifCrashA && isMobileNotifCrashB) {
    return {
      isCandidate: true,
      similarityScore: centroidSim ?? 0.79,
      reason:
        'Both clusters describe mobile app instability (iOS crash vs. Android freeze) immediately upon opening/tapping push notifications. Review whether a unified mobile push-notification troubleshooting guide should replace two OS-split clusters.',
    };
  }

  // Rule 3: Very high embedding centroid similarity + overlapping core intent stems (excluding configuration vs download or distinct failure vs setup)
  if (centroidSim !== null && centroidSim >= 0.86) {
    const wordsA = new Set(normalizeWords(clusterA.topic_name));
    const wordsB = new Set(normalizeWords(clusterB.topic_name));
    const intersection = [...wordsA].filter((w) => wordsB.has(w));
    if (intersection.length >= 2) {
      return {
        isCandidate: true,
        similarityScore: Number(centroidSim.toFixed(4)),
        reason: `High semantic similarity (${centroidSim.toFixed(2)}) with shared concepts (${intersection.join(', ')}). Confirm customer intent equivalence before merging.`,
      };
    }
  }

  return { isCandidate: false, similarityScore: centroidSim, reason: null };
}

export class ClusterMergeService {
  constructor({ db, auditService }) {
    this.db = db;
    this.audit = auditService;
  }

  _resolveTargetRunId(workspaceId, runId = null) {
    if (runId) return runId;
    return (
      this.db.get(
        `SELECT id FROM analysis_runs
         WHERE workspace_id = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
        [workspaceId]
      )?.id || null
    );
  }

  _buildClusterCentroids({ workspaceId, run, clusters }) {
    const modelName = run?.embedding_model || 'mock-embedding-local';
    const vecRows = this.db.all(
      'SELECT ticket_id, embedding FROM ticket_embeddings WHERE workspace_id = ? AND model_name = ?',
      [workspaceId, modelName]
    );
    const vecByTicketId = new Map();
    for (const r of vecRows) {
      try {
        const parsed = JSON.parse(r.embedding);
        if (Array.isArray(parsed) && parsed.length > 0) {
          vecByTicketId.set(r.ticket_id, parsed);
        }
      } catch {
        // Ignore unparseable vector
      }
    }

    const centroids = new Map();
    for (const c of clusters) {
      const links = this.db.all('SELECT ticket_id FROM cluster_ticket_links WHERE cluster_id = ?', [c.id]);
      const vecs = links.map((l) => vecByTicketId.get(l.ticket_id)).filter(Boolean);
      if (vecs.length > 0) {
        centroids.set(c.id, computeCentroid(vecs));
      }
    }
    return centroids;
  }

  ensureSuggestionsForRun({ workspaceId, runId = null }) {
    const targetRunId = this._resolveTargetRunId(workspaceId, runId);
    if (!targetRunId) return [];

    const run = this.db.get('SELECT * FROM analysis_runs WHERE id = ? AND workspace_id = ?', [
      targetRunId,
      workspaceId,
    ]);
    if (!run) return [];

    const activeClusters = this.db.all(
      `SELECT * FROM topic_clusters
       WHERE workspace_id = ? AND analysis_run_id = ? AND merge_status = 'active' AND is_outlier_bucket = 0
       ORDER BY ticket_frequency DESC, topic_name ASC`,
      [workspaceId, targetRunId]
    );
    if (activeClusters.length < 2) return [];

    const centroids = this._buildClusterCentroids({ workspaceId, run, clusters: activeClusters });

    for (let i = 0; i < activeClusters.length; i += 1) {
      for (let j = i + 1; j < activeClusters.length; j += 1) {
        const target = activeClusters[i]; // higher frequency first
        const source = activeClusters[j];

        const cA = centroids.get(target.id);
        const cB = centroids.get(source.id);
        const sim =
          cA && cB && cA.length === cB.length ? Number(cosineSimilarity(cA, cB).toFixed(4)) : null;

        const evalRes = evaluateMergeCandidatePair(source, target, sim);
        if (!evalRes.isCandidate) continue;

        const existing = this.db.get(
          `SELECT id FROM cluster_merge_suggestions
           WHERE analysis_run_id = ?
             AND ((source_cluster_id = ? AND target_cluster_id = ?) OR (source_cluster_id = ? AND target_cluster_id = ?))`,
          [targetRunId, source.id, target.id, target.id, source.id]
        );
        if (existing) continue;

        this.db.run(
          `INSERT INTO cluster_merge_suggestions (
            id, workspace_id, analysis_run_id, source_cluster_id, target_cluster_id,
            suggestion_reason, similarity_score, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [
            crypto.randomUUID(),
            workspaceId,
            targetRunId,
            source.id,
            target.id,
            evalRes.reason,
            evalRes.similarityScore,
          ]
        );
      }
    }

    return targetRunId;
  }

  listSuggestions({ workspaceId, runId = null }) {
    const targetRunId = this._resolveTargetRunId(workspaceId, runId);
    if (!targetRunId) return { runId: null, suggestions: [] };

    this.ensureSuggestionsForRun({ workspaceId, runId: targetRunId });

    const rows = this.db.all(
      `SELECT cms.*, p.email AS reviewed_by_email
       FROM cluster_merge_suggestions cms
       LEFT JOIN profiles p ON p.id = cms.reviewed_by
       WHERE cms.workspace_id = ? AND cms.analysis_run_id = ?
       ORDER BY CASE cms.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, cms.created_at DESC`,
      [workspaceId, targetRunId]
    );

    const getCluster = this.db.all.bind(this.db);
    const loadClusterDetail = (clusterId) => {
      const c = this.db.get('SELECT * FROM topic_clusters WHERE id = ?', [clusterId]);
      if (!c) return null;
      const tickets = getCluster(
        `SELECT st.id, st.external_ticket_id, st.subject_redacted, st.ticket_created_at
         FROM cluster_ticket_links ctl
         INNER JOIN support_tickets st ON st.id = ctl.ticket_id
         WHERE ctl.cluster_id = ?
         ORDER BY st.external_ticket_id ASC
         LIMIT 5`,
        [clusterId]
      );
      return {
        id: c.id,
        topic_name: c.topic_name,
        topic_description: c.topic_description,
        ticket_frequency: c.ticket_frequency,
        merge_status: c.merge_status,
        merged_into_cluster_id: c.merged_into_cluster_id,
        sample_tickets: tickets,
      };
    };

    return {
      runId: targetRunId,
      suggestions: rows.map((r) => ({
        ...r,
        source_cluster: loadClusterDetail(r.source_cluster_id),
        target_cluster: loadClusterDetail(r.target_cluster_id),
      })),
    };
  }

  decideSuggestion({
    workspaceId,
    reviewerId,
    suggestionId,
    decision,
    comment = '',
    mergedTopicName = null,
  }) {
    if (!['approved', 'rejected'].includes(decision)) {
      throw new ValidationError('Cluster merge decision must be approved or rejected.');
    }

    const suggestion = this.db.get(
      'SELECT * FROM cluster_merge_suggestions WHERE id = ? AND workspace_id = ?',
      [suggestionId, workspaceId]
    );
    if (!suggestion) throw new NotFoundError('Cluster merge suggestion not found.');
    if (suggestion.status !== 'pending') {
      throw new ConflictError(`This merge suggestion has already been ${suggestion.status}.`);
    }

    const source = this.db.get('SELECT * FROM topic_clusters WHERE id = ? AND workspace_id = ?', [
      suggestion.source_cluster_id,
      workspaceId,
    ]);
    const target = this.db.get('SELECT * FROM topic_clusters WHERE id = ? AND workspace_id = ?', [
      suggestion.target_cluster_id,
      workspaceId,
    ]);
    if (!source || !target) {
      throw new NotFoundError('Referenced source or target topic cluster could not be found.');
    }

    const cleanComment = comment ? String(comment).trim() : null;

    if (decision === 'rejected') {
      this.db.transaction(() => {
        this.db.run(
          `UPDATE cluster_merge_suggestions
           SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now'), review_comment = ?
           WHERE id = ?`,
          [reviewerId, cleanComment, suggestionId]
        );
        this.audit.log({
          workspaceId,
          actorId: reviewerId,
          action: 'cluster_merge.rejected',
          entityType: 'cluster_merge_suggestion',
          entityId: suggestionId,
          metadata: {
            sourceCluster: source.topic_name,
            targetCluster: target.topic_name,
            comment: cleanComment,
          },
        });
      });
      return this.listSuggestions({ workspaceId, runId: suggestion.analysis_run_id });
    }

    // Explicit human approval: preserve original clusters & links, create consolidated merged_target cluster
    const mergedClusterId = crypto.randomUUID();
    this.db.transaction(() => {
      const sourceLinks = this.db.all(
        `SELECT ctl.*, st.ticket_created_at, st.subject_redacted
         FROM cluster_ticket_links ctl
         INNER JOIN support_tickets st ON st.id = ctl.ticket_id
         WHERE ctl.cluster_id = ?`,
        [source.id]
      );
      const targetLinks = this.db.all(
        `SELECT ctl.*, st.ticket_created_at, st.subject_redacted
         FROM cluster_ticket_links ctl
         INNER JOIN support_tickets st ON st.id = ctl.ticket_id
         WHERE ctl.cluster_id = ?`,
        [target.id]
      );

      const ticketMap = new Map();
      for (const link of [...targetLinks, ...sourceLinks]) {
        if (!ticketMap.has(link.ticket_id)) {
          ticketMap.set(link.ticket_id, link);
        }
      }
      const uniqueTickets = [...ticketMap.values()];

      const repQuestions = [
        ...new Set([
          ...JSON.parse(target.representative_questions || '[]'),
          ...JSON.parse(source.representative_questions || '[]'),
        ]),
      ].slice(0, 5);
      const keywords = [
        ...new Set([
          ...JSON.parse(target.relevant_keywords || '[]'),
          ...JSON.parse(source.relevant_keywords || '[]'),
        ]),
      ];

      const resolvedTopicName =
        mergedTopicName && String(mergedTopicName).trim().length >= 3
          ? String(mergedTopicName).trim()
          : `${target.topic_name} / ${source.topic_name}`;
      const mergedDescription = `Human-approved consolidation of "${target.topic_name}" (${target.ticket_frequency} tickets) and "${source.topic_name}" (${source.ticket_frequency} tickets). ${cleanComment || ''}`.trim();

      this.db.run(
        `INSERT INTO topic_clusters (
          id, workspace_id, analysis_run_id, topic_name, topic_description,
          representative_questions, relevant_keywords, ticket_frequency, confidence,
          is_outlier_bucket, merged_into_cluster_id, merge_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 'merged_target')`,
        [
          mergedClusterId,
          workspaceId,
          suggestion.analysis_run_id,
          resolvedTopicName,
          mergedDescription,
          JSON.stringify(repQuestions),
          JSON.stringify(keywords),
          uniqueTickets.length,
          Number(((Number(target.confidence || 0.9) + Number(source.confidence || 0.9)) / 2).toFixed(2)),
        ]
      );

      for (const t of uniqueTickets) {
        this.db.run(
          `INSERT INTO cluster_ticket_links (id, workspace_id, cluster_id, ticket_id, similarity_score)
           VALUES (?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), workspaceId, mergedClusterId, t.ticket_id, t.similarity_score]
        );
      }

      // Preserve original clusters as audited merged_source records (never deleted!)
      this.db.run(
        `UPDATE topic_clusters
         SET merge_status = 'merged_source', merged_into_cluster_id = ?
         WHERE id IN (?, ?)`,
        [mergedClusterId, source.id, target.id]
      );

      // Copy best primary mapping onto the merged cluster
      const primaryTargetMap = this.db.get(
        'SELECT * FROM article_mappings WHERE cluster_id = ? AND is_primary = 1 ORDER BY similarity_score DESC LIMIT 1',
        [target.id]
      );
      const primarySourceMap = this.db.get(
        'SELECT * FROM article_mappings WHERE cluster_id = ? AND is_primary = 1 ORDER BY similarity_score DESC LIMIT 1',
        [source.id]
      );
      const bestMap = primaryTargetMap || primarySourceMap;
      if (bestMap) {
        const combinedMissing = [
          ...new Set([
            ...JSON.parse(primaryTargetMap?.missing_information || '[]'),
            ...JSON.parse(primarySourceMap?.missing_information || '[]'),
          ]),
        ];
        this.db.run(
          `INSERT INTO article_mappings (
            id, workspace_id, analysis_run_id, cluster_id, article_id, similarity_score,
            relevance_tier, coverage_status, original_ai_status, validation_reasons,
            explanation, missing_information, supporting_evidence, model_confidence, is_primary
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          [
            crypto.randomUUID(),
            workspaceId,
            suggestion.analysis_run_id,
            mergedClusterId,
            bestMap.article_id,
            bestMap.similarity_score,
            bestMap.relevance_tier || 'weak_candidate',
            bestMap.coverage_status,
            bestMap.original_ai_status || bestMap.coverage_status,
            bestMap.validation_reasons || '[]',
            bestMap.explanation,
            JSON.stringify(combinedMissing),
            bestMap.supporting_evidence || '[]',
            bestMap.model_confidence,
          ]
        );

        // Insert consolidated knowledge gap for non-COVERED merged topic
        if (bestMap.coverage_status !== 'COVERED') {
          const runRow = this.db.get('SELECT priority_weights FROM analysis_runs WHERE id = ?', [
            suggestion.analysis_run_id,
          ]);
          const weights = JSON.parse(runRow?.priority_weights || '{}');
          const maxFreqRow = this.db.get(
            "SELECT MAX(ticket_frequency) AS maxf FROM topic_clusters WHERE analysis_run_id = ? AND merge_status != 'merged_source'",
            [suggestion.analysis_run_id]
          );
          const maxFreq = Math.max(uniqueTickets.length, maxFreqRow?.maxf || 1);
          const severity =
            bestMap.coverage_status === 'MISSING'
              ? 100
              : bestMap.coverage_status === 'PARTIALLY_COVERED'
                ? 70
                : 55;
          const allDates = this.db
            .all('SELECT ticket_created_at FROM support_tickets WHERE workspace_id = ?', [workspaceId])
            .map((r) => Date.parse(r.ticket_created_at))
            .filter((ms) => !Number.isNaN(ms));
          const refDate = new Date(Math.max(...allDates, Date.now()));
          const recency = computeRecencyScore(
            uniqueTickets.map((t) => t.ticket_created_at),
            refDate
          );
          const calc = calculatePriorityComponents({
            frequencyCount: uniqueTickets.length,
            maxFrequencyCount: maxFreq,
            severityScore: severity,
            recencyScore: recency,
            weights,
          });

          this.db.run(
            `INSERT INTO knowledge_gaps (
              id, workspace_id, analysis_run_id, cluster_id, article_id, gap_type,
              coverage_status, maintenance_category, frequency_score, severity_score, recency_score,
              priority_score, priority_reason, recommended_action, evidence, review_status
            ) VALUES (?, ?, ?, ?, ?, 'coverage_gap', ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [
              crypto.randomUUID(),
              workspaceId,
              suggestion.analysis_run_id,
              mergedClusterId,
              bestMap.article_id,
              bestMap.coverage_status,
              calc.frequencyScore,
              calc.severityScore,
              calc.recencyScore,
              calc.priorityScore,
              `${calc.reason} (${uniqueTickets.length} tickets across merged topic; status=${bestMap.coverage_status}).`,
              bestMap.coverage_status === 'PARTIALLY_COVERED'
                ? 'Update the matched knowledge-base article for the consolidated customer topic.'
                : 'Author a consolidated knowledge-base article covering both merged customer intents.',
              JSON.stringify({
                explanation: bestMap.explanation,
                missing_information: combinedMissing,
                supporting_evidence: JSON.parse(bestMap.supporting_evidence || '[]'),
                similarity_score: bestMap.similarity_score,
                merged_from_clusters: [target.topic_name, source.topic_name],
                representative_questions: repQuestions,
              }),
            ]
          );
        }
      }

      // Mark unreviewed source/target gaps as superseded via audit trail without deleting any rows
      const oldGaps = this.db.all(
        "SELECT id, coverage_status FROM knowledge_gaps WHERE cluster_id IN (?, ?) AND review_status = 'pending'",
        [source.id, target.id]
      );
      for (const og of oldGaps) {
        this.db.run(
          "UPDATE knowledge_gaps SET review_status = 'reclassified', updated_at = datetime('now') WHERE id = ?",
          [og.id]
        );
        this.db.run(
          `INSERT INTO review_decisions (
            id, workspace_id, knowledge_gap_id, reviewer_id, decision,
            previous_classification, updated_classification, comments
          ) VALUES (?, ?, ?, ?, 'comment', ?, ?, ?)`,
          [
            crypto.randomUUID(),
            workspaceId,
            og.id,
            reviewerId,
            og.coverage_status,
            og.coverage_status,
            `Consolidated via human-approved cluster merge into "${resolvedTopicName}" (${mergedClusterId}).`,
          ]
        );
      }

      this.db.run(
        `UPDATE cluster_merge_suggestions
         SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now'),
             review_comment = ?, merged_cluster_id = ?
         WHERE id = ?`,
        [reviewerId, cleanComment, mergedClusterId, suggestionId]
      );

      this.audit.log({
        workspaceId,
        actorId: reviewerId,
        action: 'cluster_merge.approved',
        entityType: 'cluster_merge_suggestion',
        entityId: suggestionId,
        metadata: {
          sourceClusterId: source.id,
          targetClusterId: target.id,
          mergedClusterId,
          mergedTopicName: resolvedTopicName,
          combinedTicketCount: uniqueTickets.length,
          comment: cleanComment,
        },
      });
    });

    return this.listSuggestions({ workspaceId, runId: suggestion.analysis_run_id });
  }
}
