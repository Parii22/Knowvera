import crypto from 'node:crypto';

const COVERAGE_SEVERITY = {
  MISSING: 100,
  PARTIALLY_COVERED: 70,
  NEEDS_REVIEW: 55,
  COVERED: 0,
};

const MAINTENANCE_SEVERITY = {
  evidence_backed_contradiction: 90,
  confirmed_outdated: 75,
  potential_inconsistency: 60,
  duplicate_overlap: 45,
  age_based_suggestion: 30,
};

const MAINTENANCE_GAP_TYPE = {
  age_based_suggestion: 'outdated_article',
  confirmed_outdated: 'outdated_article',
  potential_inconsistency: 'contradiction',
  evidence_backed_contradiction: 'contradiction',
  duplicate_overlap: 'overlap',
};

export function computeRecencyScore(timestamps, referenceDate = new Date()) {
  if (!timestamps || timestamps.length === 0) return 0;
  const refMs = referenceDate.getTime();
  const validMs = timestamps.map((t) => Date.parse(t)).filter((ms) => !Number.isNaN(ms));
  if (validMs.length === 0) return 0;
  const newestMs = Math.max(...validMs);
  const ageDays = Math.max(0, (refMs - newestMs) / (1000 * 60 * 60 * 24));
  if (ageDays <= 7) return 100;
  if (ageDays >= 97) return 10;
  return Number((100 - ((ageDays - 7) / 90) * 90).toFixed(2));
}

export function calculatePriorityComponents({
  frequencyCount,
  maxFrequencyCount,
  severityScore,
  recencyScore,
  weights,
}) {
  const wF = Number(weights?.frequency ?? 0.5);
  const wS = Number(weights?.severity ?? 0.3);
  const wR = Number(weights?.recency ?? 0.2);

  const frequencyScore =
    maxFrequencyCount > 0 ? Number(((frequencyCount / maxFrequencyCount) * 100).toFixed(2)) : 0;
  const normSeverity = Math.min(100, Math.max(0, Number(severityScore.toFixed(2))));
  const normRecency = Math.min(100, Math.max(0, Number(recencyScore.toFixed(2))));

  const priorityScore = Number(
    (wF * frequencyScore + wS * normSeverity + wR * normRecency).toFixed(2)
  );

  const reason = `Priority ${priorityScore}/100 = (${wF} × Frequency ${frequencyScore}) + (${wS} × Severity ${normSeverity}) + (${wR} × Recency ${normRecency}).`;

  return {
    frequencyScore,
    severityScore: normSeverity,
    recencyScore: normRecency,
    priorityScore,
    reason,
  };
}

export class PriorityScoringService {
  constructor(db) {
    this.db = db;
  }

  async scoreAndPersist({
    workspaceId,
    analysisRunId,
    clusters,
    evaluatedMappings,
    maintenanceFindings,
    weights,
    contradictionPriorityFloor = 72,
  }) {
    const clusterById = new Map((clusters || []).map((c) => [c.id, c]));
    const maxFrequency = Math.max(
      1,
      ...(clusters || []).map((c) => Number(c.ticket_frequency || 0))
    );

    // Use the newest ticket date in the dataset as reference date so historical imports score meaningfully
    const allTicketDates = (clusters || []).flatMap((c) =>
      (c.tickets || []).map((t) => t.ticket_created_at)
    );
    const maxTicketMs = Math.max(
      ...allTicketDates.map((d) => Date.parse(d)).filter((ms) => !Number.isNaN(ms)),
      Date.now()
    );
    const referenceDate = new Date(maxTicketMs);

    const persistedGaps = [];

    this.db.transaction(() => {
      // 1. Coverage gaps (MISSING, PARTIALLY_COVERED, NEEDS_REVIEW)
      for (const mapping of evaluatedMappings || []) {
        if (!mapping.is_primary) continue;
        if (mapping.coverage_status === 'COVERED') continue;

        const cluster = clusterById.get(mapping.cluster_id);
        if (!cluster) continue;

        const severity = COVERAGE_SEVERITY[mapping.coverage_status] ?? 55;
        const recency = computeRecencyScore(
          (cluster.tickets || []).map((t) => t.ticket_created_at),
          referenceDate
        );

        const calc = calculatePriorityComponents({
          frequencyCount: cluster.ticket_frequency,
          maxFrequencyCount: maxFrequency,
          severityScore: severity,
          recencyScore: recency,
          weights,
        });

        const recommendedAction =
          mapping.coverage_status === 'PARTIALLY_COVERED'
            ? 'Update the matched knowledge-base article to address unanswered customer questions.'
            : mapping.coverage_status === 'MISSING'
              ? 'Author a new knowledge-base article covering this recurring customer topic.'
              : 'Perform human review to verify whether existing documentation covers this topic.';

        const gapId = crypto.randomUUID();
        const evidence = {
          explanation: mapping.explanation,
          missing_information: mapping.missing_information,
          supporting_evidence: mapping.supporting_evidence,
          similarity_score: mapping.similarity_score,
          model_confidence: mapping.model_confidence,
          representative_questions: cluster.representative_questions,
        };

        this.db.run(
          `INSERT INTO knowledge_gaps (
            id, workspace_id, analysis_run_id, cluster_id, article_id, gap_type,
            coverage_status, maintenance_category, frequency_score, severity_score, recency_score,
            priority_score, priority_reason, recommended_action, evidence, review_status
          ) VALUES (?, ?, ?, ?, ?, 'coverage_gap', ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [
            gapId,
            workspaceId,
            analysisRunId,
            cluster.id,
            mapping.article_id,
            mapping.coverage_status,
            calc.frequencyScore,
            calc.severityScore,
            calc.recencyScore,
            calc.priorityScore,
            `${calc.reason} (${cluster.ticket_frequency} ticket(s); status=${mapping.coverage_status}).`,
            recommendedAction,
            JSON.stringify(evidence),
          ]
        );

        persistedGaps.push({ id: gapId, priority_score: calc.priorityScore });
      }

      // 2. Maintenance findings (outdated / contradiction / overlap) with configurable risk floor
      const floor = Math.min(100, Math.max(0, Number(contradictionPriorityFloor ?? 72)));
      const maintenanceRiskFloor = {
        evidence_backed_contradiction: floor,
        confirmed_outdated: Math.max(0, Math.round(floor * 0.85)),
        potential_inconsistency: Math.max(0, Math.round(floor * 0.78)),
        duplicate_overlap: 0,
        age_based_suggestion: 0,
      };

      for (const finding of maintenanceFindings || []) {
        const severity = MAINTENANCE_SEVERITY[finding.finding_type] ?? 50;
        const calc = calculatePriorityComponents({
          frequencyCount: 0,
          maxFrequencyCount: maxFrequency,
          severityScore: severity,
          recencyScore: 50,
          weights,
        });
        const appliedRiskFloor = maintenanceRiskFloor[finding.finding_type] ?? 0;
        const effectivePriorityScore = Math.max(calc.priorityScore, appliedRiskFloor);
        const reasonNote =
          appliedRiskFloor > calc.priorityScore
            ? `${finding.summary} [Risk-weighted priority ${effectivePriorityScore}/100: ${finding.finding_type} risk floor ${appliedRiskFloor}; base unweighted score ${calc.priorityScore}/100]`
            : `${finding.summary} [${calc.reason}]`;

        const gapId = crypto.randomUUID();
        this.db.run(
          `INSERT INTO knowledge_gaps (
            id, workspace_id, analysis_run_id, cluster_id, article_id, gap_type,
            coverage_status, maintenance_category, frequency_score, severity_score, recency_score,
            priority_score, priority_reason, recommended_action, evidence, review_status
          ) VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [
            gapId,
            workspaceId,
            analysisRunId,
            finding.primaryArticle.id,
            MAINTENANCE_GAP_TYPE[finding.finding_type] || 'outdated_article',
            finding.finding_type,
            calc.frequencyScore,
            calc.severityScore,
            calc.recencyScore,
            effectivePriorityScore,
            reasonNote,
            finding.recommended_action,
            JSON.stringify({
              article_ids: finding.article_ids,
              conflicting_passages: finding.conflicting_passages,
              confidence: finding.confidence,
              requires_human_review: finding.requires_human_review,
              risk_floor_applied: appliedRiskFloor > calc.priorityScore ? appliedRiskFloor : null,
            }),
          ]
        );
        persistedGaps.push({ id: gapId, priority_score: effectivePriorityScore });
      }
    });

    return persistedGaps.sort((a, b) => b.priority_score - a.priority_score);
  }
}
