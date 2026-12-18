import crypto from 'node:crypto';
import { NotFoundError, ValidationError } from '../../utils/errors.js';

const VALID_CLASSIFICATIONS = new Set([
  'COVERED',
  'PARTIALLY_COVERED',
  'MISSING',
  'NEEDS_REVIEW',
  'age_based_suggestion',
  'potential_inconsistency',
  'evidence_backed_contradiction',
  'confirmed_outdated',
  'duplicate_overlap',
]);

export class ReviewService {
  constructor({ db, auditService }) {
    this.db = db;
    this.audit = auditService;
  }

  getGapDetail({ workspaceId, gapId }) {
    const gap = this.db.get(
      `SELECT kg.*,
              tc.topic_name, tc.topic_description, tc.ticket_frequency, tc.representative_questions,
              ka.external_article_id, ka.title AS article_title, ka.category AS article_category, ka.last_updated AS article_last_updated
       FROM knowledge_gaps kg
       LEFT JOIN topic_clusters tc ON tc.id = kg.cluster_id
       LEFT JOIN knowledge_articles ka ON ka.id = kg.article_id
       WHERE kg.id = ? AND kg.workspace_id = ?`,
      [gapId, workspaceId]
    );
    if (!gap) throw new NotFoundError('Knowledge gap not found.');

    const tickets = gap.cluster_id
      ? this.db.all(
          `SELECT st.id, st.external_ticket_id, st.subject_redacted, st.category, st.ticket_created_at,
                  ctl.similarity_score
           FROM cluster_ticket_links ctl
           INNER JOIN support_tickets st ON st.id = ctl.ticket_id
           WHERE ctl.cluster_id = ?
           ORDER BY st.ticket_created_at DESC`,
          [gap.cluster_id]
        )
      : [];

    const mappings = gap.cluster_id
      ? this.db.all(
          `SELECT am.*, ka.external_article_id, ka.title AS article_title, ka.last_updated AS article_last_updated
           FROM article_mappings am
           LEFT JOIN knowledge_articles ka ON ka.id = am.article_id
           WHERE am.cluster_id = ?
           ORDER BY am.similarity_score DESC`,
          [gap.cluster_id]
        )
      : [];

    const decisions = this.db.all(
      `SELECT rd.*, p.email AS reviewer_email, p.full_name AS reviewer_name
       FROM review_decisions rd
       LEFT JOIN profiles p ON p.id = rd.reviewer_id
       WHERE rd.knowledge_gap_id = ? AND rd.workspace_id = ?
       ORDER BY rd.created_at DESC`,
      [gapId, workspaceId]
    );

    const briefs = this.db.all(
      'SELECT id, title, status, brief_type, created_at FROM article_briefs WHERE knowledge_gap_id = ? AND workspace_id = ?',
      [gapId, workspaceId]
    );

    return {
      ...gap,
      representative_questions: JSON.parse(gap.representative_questions || '[]'),
      evidence: JSON.parse(gap.evidence || '{}'),
      tickets,
      mappings: mappings.map((m) => ({
        ...m,
        is_primary: Boolean(m.is_primary),
        missing_information: JSON.parse(m.missing_information || '[]'),
        supporting_evidence: JSON.parse(m.supporting_evidence || '[]'),
      })),
      decisions,
      briefs,
    };
  }

  submitDecision({
    workspaceId,
    reviewerId,
    gapId,
    decision,
    updatedClassification = null,
    comments = '',
  }) {
    if (!['approved', 'rejected', 'reclassified', 'comment'].includes(decision)) {
      throw new ValidationError('Decision must be approved, rejected, reclassified, or comment.');
    }

    const gap = this.db.get(
      'SELECT * FROM knowledge_gaps WHERE id = ? AND workspace_id = ?',
      [gapId, workspaceId]
    );
    if (!gap) throw new NotFoundError('Knowledge gap not found.');

    const previousClassification =
      gap.human_classification || gap.coverage_status || gap.maintenance_category;

    if (decision === 'reclassified') {
      if (!updatedClassification || !VALID_CLASSIFICATIONS.has(updatedClassification)) {
        throw new ValidationError('Valid updatedClassification is required when reclassifying.');
      }
    }

    const decisionId = crypto.randomUUID();
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO review_decisions (
          id, workspace_id, knowledge_gap_id, article_id, reviewer_id, decision,
          previous_classification, updated_classification, comments
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          decisionId,
          workspaceId,
          gapId,
          gap.article_id,
          reviewerId,
          decision,
          previousClassification,
          updatedClassification || previousClassification,
          comments ? String(comments).trim() : null,
        ]
      );

      if (decision !== 'comment') {
        const nextHumanClass =
          decision === 'reclassified' ? updatedClassification : gap.human_classification;
        this.db.run(
          `UPDATE knowledge_gaps
           SET review_status = ?, human_classification = ?, updated_at = datetime('now')
           WHERE id = ? AND workspace_id = ?`,
          [decision, nextHumanClass, gapId, workspaceId]
        );
      }

      this.audit.log({
        workspaceId,
        actorId: reviewerId,
        action: `gap.review_${decision}`,
        entityType: 'knowledge_gap',
        entityId: gapId,
        metadata: {
          previousClassification,
          updatedClassification: updatedClassification || previousClassification,
          comments,
        },
      });
    });

    return this.getGapDetail({ workspaceId, gapId });
  }

  recordPublication({
    workspaceId,
    userId,
    briefId = null,
    articleId = null,
    clusterId = null,
    title,
    publishedAt = null,
    notes = '',
  }) {
    let resolvedClusterId = clusterId;
    let resolvedArticleId = articleId;
    let resolvedTitle = title ? String(title).trim() : '';

    if (briefId) {
      const brief = this.db.get(
        'SELECT * FROM article_briefs WHERE id = ? AND workspace_id = ?',
        [briefId, workspaceId]
      );
      if (!brief) throw new NotFoundError('Article brief not found.');
      if (!['approved', 'published'].includes(brief.status)) {
        throw new ValidationError(
          'Human approval of the article brief is required before recording publication.'
        );
      }
      resolvedTitle = resolvedTitle || brief.title;
      resolvedArticleId = resolvedArticleId || brief.target_article_id;
      if (!resolvedClusterId) {
        const gap = this.db.get('SELECT cluster_id FROM knowledge_gaps WHERE id = ?', [
          brief.knowledge_gap_id,
        ]);
        resolvedClusterId = gap?.cluster_id || null;
      }
    }

    if (!resolvedTitle) {
      throw new ValidationError('Publication title is required.');
    }

    const pubDate = publishedAt ? new Date(publishedAt) : new Date();
    if (Number.isNaN(pubDate.getTime())) {
      throw new ValidationError('Invalid publishedAt timestamp.');
    }

    const publicationId = crypto.randomUUID();
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO article_publications (
          id, workspace_id, brief_id, article_id, cluster_id, title, published_at, published_by, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          publicationId,
          workspaceId,
          briefId,
          resolvedArticleId,
          resolvedClusterId,
          resolvedTitle,
          pubDate.toISOString(),
          userId,
          notes ? String(notes).trim() : null,
        ]
      );

      if (briefId) {
        this.db.run(
          `UPDATE article_briefs SET status = 'published', updated_at = datetime('now')
           WHERE id = ? AND workspace_id = ?`,
          [briefId, workspaceId]
        );
      }

      this.audit.log({
        workspaceId,
        actorId: userId,
        action: 'article.published_recorded',
        entityType: 'article_publication',
        entityId: publicationId,
        metadata: { briefId, articleId: resolvedArticleId, clusterId: resolvedClusterId, title: resolvedTitle },
      });
    });

    return this.db.get('SELECT * FROM article_publications WHERE id = ?', [publicationId]);
  }

  listPublications(workspaceId) {
    return this.db.all(
      `SELECT ap.*, tc.topic_name, p.email AS published_by_email, ka.external_article_id
       FROM article_publications ap
       LEFT JOIN topic_clusters tc ON tc.id = ap.cluster_id
       LEFT JOIN profiles p ON p.id = ap.published_by
       LEFT JOIN knowledge_articles ka ON ka.id = ap.article_id
       WHERE ap.workspace_id = ?
       ORDER BY ap.published_at DESC`,
      [workspaceId]
    );
  }
}
