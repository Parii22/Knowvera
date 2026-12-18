import crypto from 'node:crypto';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import { computeCentroid, cosineSimilarity } from '../vector/VectorStore.js';

const NON_CAUSAL_CAVEAT =
  'Observed change in matched ticket volume across comparable time windows. Declines or increases are observational only and do not establish causal proof that the article alone caused the change.';

export function computeWindowComparison({ beforeCount, afterCount, isCompleteWindow }) {
  const absoluteChange = afterCount - beforeCount;
  // Formula: Reduction (%) = ((Before - After) / Before) * 100
  const reductionPercent =
    beforeCount > 0 ? Number((((beforeCount - afterCount) / beforeCount) * 100).toFixed(2)) : null;

  return {
    beforeCount,
    afterCount,
    absoluteChange,
    reductionPercent,
    isCompleteWindow: Boolean(isCompleteWindow),
    caveatNote: isCompleteWindow
      ? NON_CAUSAL_CAVEAT
      : `${NON_CAUSAL_CAVEAT} Note: The post-publication measurement window is still incomplete based on available ticket dates.`,
  };
}

export class RepeatTicketService {
  constructor({ db, vectorStore, aiProvider, auditService }) {
    this.db = db;
    this.vectorStore = vectorStore;
    this.aiProvider = aiProvider;
    this.audit = auditService;
  }

  async computeForWorkspace({ workspaceId, userId, windowDays = 30, similarityThreshold = 0.62 }) {
    const days = Number(windowDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new ValidationError('windowDays must be an integer between 1 and 365.');
    }

    const publications = this.db.all(
      `SELECT ap.*, tc.topic_name
       FROM article_publications ap
       LEFT JOIN topic_clusters tc ON tc.id = ap.cluster_id
       WHERE ap.workspace_id = ?
       ORDER BY ap.published_at DESC`,
      [workspaceId]
    );

    if (publications.length === 0) {
      return { metrics: [], publicationsCount: 0 };
    }

    const tickets = this.db.all(
      'SELECT * FROM support_tickets WHERE workspace_id = ? ORDER BY ticket_created_at ASC',
      [workspaceId]
    );

    const ticketVecMap =
      tickets.length > 0
        ? await this.vectorStore.ensureTicketEmbeddings({
            workspaceId,
            tickets,
            aiProvider: this.aiProvider,
          })
        : new Map();

    const latestTicketMs =
      tickets.length > 0
        ? Math.max(...tickets.map((t) => Date.parse(t.ticket_created_at)).filter((m) => !Number.isNaN(m)))
        : 0;

    const results = [];

    for (const pub of publications) {
      if (!pub.cluster_id) continue;

      // Build topic centroid from the tickets originally linked to this cluster
      const clusterLinks = this.db.all(
        'SELECT ticket_id FROM cluster_ticket_links WHERE cluster_id = ? AND workspace_id = ?',
        [pub.cluster_id, workspaceId]
      );
      const originalTicketIds = new Set(clusterLinks.map((l) => l.ticket_id));
      const centroidVectors = [...originalTicketIds]
        .map((tid) => ticketVecMap.get(tid))
        .filter(Boolean);

      if (centroidVectors.length === 0) continue;
      const centroid = computeCentroid(centroidVectors);

      const pubMs = Date.parse(pub.published_at);
      const msPerDay = 1000 * 60 * 60 * 24;
      const beforeStartMs = pubMs - days * msPerDay;
      const beforeEndMs = pubMs;
      const afterStartMs = pubMs;
      const afterEndMs = pubMs + days * msPerDay;

      // Associate all workspace tickets (including subsequent imports) matching the cluster centroid
      const matchedBefore = [];
      const matchedAfter = [];

      for (const t of tickets) {
        const tMs = Date.parse(t.ticket_created_at);
        if (Number.isNaN(tMs)) continue;
        if (tMs < beforeStartMs || tMs >= afterEndMs) continue;

        const isOriginalMember = originalTicketIds.has(t.id);
        const sim = cosineSimilarity(ticketVecMap.get(t.id), centroid);
        if (!isOriginalMember && sim < similarityThreshold) continue;

        if (tMs >= beforeStartMs && tMs < beforeEndMs) {
          matchedBefore.push(t);
        } else if (tMs >= afterStartMs && tMs < afterEndMs) {
          matchedAfter.push(t);
        }
      }

      const isCompleteWindow = latestTicketMs >= afterEndMs || Date.now() >= afterEndMs;
      const comparison = computeWindowComparison({
        beforeCount: matchedBefore.length,
        afterCount: matchedAfter.length,
        isCompleteWindow,
      });

      const metricId = crypto.randomUUID();
      const beforeStartIso = new Date(beforeStartMs).toISOString();
      const beforeEndIso = new Date(beforeEndMs).toISOString();
      const afterStartIso = new Date(afterStartMs).toISOString();
      const afterEndIso = new Date(afterEndMs).toISOString();

      this.db.run(
        `INSERT INTO ticket_metrics (
          id, workspace_id, publication_id, cluster_id, window_days,
          before_count, after_count, absolute_change, percentage_change,
          is_complete_window, before_start, before_end, after_start, after_end, caveat_note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          metricId,
          workspaceId,
          pub.id,
          pub.cluster_id,
          days,
          comparison.beforeCount,
          comparison.afterCount,
          comparison.absoluteChange,
          comparison.reductionPercent,
          comparison.isCompleteWindow ? 1 : 0,
          beforeStartIso,
          beforeEndIso,
          afterStartIso,
          afterEndIso,
          comparison.caveatNote,
        ]
      );

      results.push({
        id: metricId,
        publication_id: pub.id,
        publication_title: pub.title,
        published_at: pub.published_at,
        cluster_id: pub.cluster_id,
        topic_name: pub.topic_name,
        window_days: days,
        before_count: comparison.beforeCount,
        after_count: comparison.afterCount,
        absolute_change: comparison.absoluteChange,
        reduction_percent: comparison.reductionPercent,
        is_complete_window: comparison.isCompleteWindow,
        sample_size: comparison.beforeCount + comparison.afterCount,
        before_start: beforeStartIso,
        before_end: beforeEndIso,
        after_start: afterStartIso,
        after_end: afterEndIso,
        caveat_note: comparison.caveatNote,
        trend: this._buildDailyTrend(matchedBefore, matchedAfter, beforeStartMs, afterEndMs),
      });
    }

    if (userId) {
      this.audit.log({
        workspaceId,
        actorId: userId,
        action: 'metrics.computed',
        entityType: 'ticket_metrics',
        metadata: { windowDays: days, evaluatedPublications: results.length },
      });
    }

    return { metrics: results, publicationsCount: publications.length };
  }

  listMetrics({ workspaceId }) {
    const rows = this.db.all(
      `SELECT tm.*, ap.title AS publication_title, ap.published_at, tc.topic_name
       FROM ticket_metrics tm
       INNER JOIN article_publications ap ON ap.id = tm.publication_id
       LEFT JOIN topic_clusters tc ON tc.id = tm.cluster_id
       WHERE tm.workspace_id = ?
       ORDER BY tm.computed_at DESC`,
      [workspaceId]
    );
    return rows.map((r) => {
      const ticketsInRange = this.db.all(
        `SELECT ticket_created_at FROM support_tickets
         WHERE workspace_id = ? AND ticket_created_at >= ? AND ticket_created_at <= ?
         ORDER BY ticket_created_at ASC`,
        [workspaceId, r.before_start, r.after_end]
      );
      const trend = this._buildDailyTrend(
        ticketsInRange,
        [],
        Date.parse(r.before_start),
        Date.parse(r.after_end)
      );
      return {
        ...r,
        is_complete_window: Boolean(r.is_complete_window),
        reduction_percent: r.percentage_change,
        sample_size: r.before_count + r.after_count,
        trend,
      };
    });
  }

  getPublicationMetric({ workspaceId, publicationId }) {
    const row = this.db.get(
      'SELECT id FROM article_publications WHERE id = ? AND workspace_id = ?',
      [publicationId, workspaceId]
    );
    if (!row) throw new NotFoundError('Article publication not found.');
    return this.listMetrics({ workspaceId }).filter((m) => m.publication_id === publicationId);
  }

  _buildDailyTrend(beforeTickets, afterTickets, startMs, endMs) {
    const countsByDay = new Map();
    for (const t of [...beforeTickets, ...afterTickets]) {
      const day = String(t.ticket_created_at).slice(0, 10);
      countsByDay.set(day, (countsByDay.get(day) || 0) + 1);
    }
    const entries = [...countsByDay.entries()]
      .filter(([day]) => {
        const ms = Date.parse(day);
        return ms >= startMs && ms <= endMs;
      })
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, count]) => ({ date, count }));
    return entries;
  }
}
