import crypto from 'node:crypto';

function verifySupportingEvidence(evidenceList, candidateArticles) {
  const articleMap = new Map(candidateArticles.map((a) => [a.external_article_id, a]));
  const verified = [];
  for (const item of evidenceList || []) {
    const art = articleMap.get(item.article_id);
    if (!art) continue;
    const normBody = String(art.content || '').replace(/\s+/g, ' ').toLowerCase();
    const normExcerpt = String(item.excerpt || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (normExcerpt && normBody.includes(normExcerpt.slice(0, 60))) {
      verified.push(item);
    }
  }
  return verified;
}

export class CoverageEvaluationService {
  constructor({ db, aiRunner }) {
    this.db = db;
    this.aiRunner = aiRunner;
  }

  async evaluateRun({ workspaceId, analysisRunId, clusters, candidateMappingsByCluster }) {
    const persisted = [];
    const aiTasks = [];

    for (const cluster of clusters) {
      const candidates = candidateMappingsByCluster.get(cluster.id) || [];

      if (candidates.length === 0) {
        const mappingId = crypto.randomUUID();
        const explanation =
          'No knowledge-base articles met the minimum relevance threshold (>= 0.64) for this topic.';
        const missing = [
          `Create new documentation covering: ${(cluster.representative_questions || [cluster.topic_name])[0]}`,
        ];
        const validationReasons = [
          'No candidate article met minimum vector relevance threshold (>= 0.64).',
        ];

        this.db.run(
          `INSERT INTO article_mappings (
            id, workspace_id, analysis_run_id, cluster_id, article_id, similarity_score,
            relevance_tier, coverage_status, original_ai_status, validation_reasons,
            explanation, missing_information, supporting_evidence, model_confidence, is_primary
          ) VALUES (?, ?, ?, ?, NULL, 0, 'no_relevant_candidate', 'MISSING', 'MISSING', ?, ?, ?, '[]', 0.9, 1)`,
          [
            mappingId,
            workspaceId,
            analysisRunId,
            cluster.id,
            JSON.stringify(validationReasons),
            explanation,
            JSON.stringify(missing),
          ]
        );

        persisted.push({
          id: mappingId,
          cluster_id: cluster.id,
          article_id: null,
          similarity_score: 0,
          relevance_tier: 'no_relevant_candidate',
          coverage_status: 'MISSING',
          original_ai_status: 'MISSING',
          validation_reasons: validationReasons,
          explanation,
          missing_information: missing,
          supporting_evidence: [],
          model_confidence: 0.9,
          is_primary: true,
        });
        continue;
      }

      const payload = {
        topic: {
          topic_name: cluster.topic_name,
          topic_description: cluster.topic_description,
          representative_questions: cluster.representative_questions,
          relevant_keywords: cluster.relevant_keywords,
          ticket_frequency: cluster.ticket_frequency,
        },
        candidate_articles: candidates.map((c) => ({
          article_id: c.article.external_article_id,
          title: c.article.title,
          category: c.article.category,
          last_updated: c.article.last_updated,
          similarity_score: c.similarityScore,
          content: c.article.content,
        })),
      };

      aiTasks.push({ cluster, candidates, payload });
    }

    const concurrency = this.aiRunner?.aiManager?.providerName === 'mock' ? 1 : 4;
    const aiOutputs = new Array(aiTasks.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < aiTasks.length) {
        const idx = cursor;
        cursor += 1;
        aiOutputs[idx] = await this.aiRunner.runPrompt({
          workspaceId,
          promptKey: 'article_coverage',
          payload: aiTasks[idx].payload,
          analysisRunId,
          stageName: 'evaluate_coverage',
        });
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, aiTasks.length) }, () => worker())
    );

    for (let i = 0; i < aiTasks.length; i += 1) {
      const { cluster, candidates } = aiTasks[i];
      const { data } = aiOutputs[i];

      const candidateByExtId = new Map(candidates.map((c) => [c.article.external_article_id, c]));
      const verifiedEvidence = verifySupportingEvidence(
        data.supporting_evidence,
        candidates.map((c) => c.article)
      );

      // Guardrails:
      // 1) Low-confidence COVERED decisions, missing verified evidence, contradictory missing_information,
      //    or weak primary candidates (< 0.72) must escalate to NEEDS_REVIEW
      // 2) PARTIALLY_COVERED without meaningful missing_information must escalate to NEEDS_REVIEW
      // Never fabricate missing_information; preserve original_ai_status + validation_reasons for auditability.
      const originalAiStatus = data.coverage_status;
      let finalStatus = originalAiStatus;
      const missingItems = (data.missing_information || []).filter(
        (m) => String(m || '').trim().length > 0
      );
      const validationReasons = [];
      const topRelevanceTier = candidates[0]?.relevanceTier || 'weak_candidate';

      if (finalStatus === 'PARTIALLY_COVERED' && !missingItems.some((m) => m.trim().length >= 5)) {
        finalStatus = 'NEEDS_REVIEW';
        validationReasons.push(
          'AI classified PARTIALLY_COVERED without specifying meaningful missing_information items.'
        );
      } else if (finalStatus === 'COVERED') {
        if (data.confidence < 0.6) {
          validationReasons.push('Model confidence below 0.60 threshold for COVERED classification.');
        }
        if (verifiedEvidence.length === 0) {
          validationReasons.push(
            'No verbatim supporting_evidence excerpt was verified inside supplied candidate article content.'
          );
        }
        if (missingItems.length > 0) {
          validationReasons.push(
            'AI classified COVERED while simultaneously reporting unresolved missing_information items.'
          );
        }
        if (topRelevanceTier !== 'strong_candidate') {
          validationReasons.push(
            `Top matched article relevance tier is ${topRelevanceTier} (< 0.72 strong threshold) and cannot independently establish COVERED.`
          );
        }
        if (validationReasons.length > 0) {
          finalStatus = 'NEEDS_REVIEW';
        }
      }

      const matchedByExtId = new Map((data.matched_articles || []).map((m) => [m.article_id, m]));

      this.db.transaction(() => {
        candidates.forEach((cand, idx) => {
          const extId = cand.article.external_article_id;
          const matchInfo = matchedByExtId.get(extId);
          const artEvidence = verifiedEvidence.filter((e) => e.article_id === extId);
          const relevanceTier = cand.relevanceTier || 'weak_candidate';

          let rowStatus = finalStatus;
          if (idx > 0 && matchInfo?.relevance === 'irrelevant') {
            rowStatus = 'MISSING';
          }

          const mappingId = crypto.randomUUID();
          const explanation =
            idx === 0
              ? data.explanation
              : matchInfo?.notes || data.explanation;

          this.db.run(
            `INSERT INTO article_mappings (
              id, workspace_id, analysis_run_id, cluster_id, article_id, similarity_score,
              relevance_tier, coverage_status, original_ai_status, validation_reasons,
              explanation, missing_information, supporting_evidence, model_confidence, is_primary
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              mappingId,
              workspaceId,
              analysisRunId,
              cluster.id,
              cand.article.id,
              cand.similarityScore,
              relevanceTier,
              rowStatus,
              originalAiStatus,
              JSON.stringify(idx === 0 ? validationReasons : []),
              explanation,
              JSON.stringify(idx === 0 ? missingItems : []),
              JSON.stringify(artEvidence),
              data.confidence,
              idx === 0 ? 1 : 0,
            ]
          );

          if (idx === 0) {
            persisted.push({
              id: mappingId,
              cluster_id: cluster.id,
              article_id: cand.article.id,
              candidate_articles: candidates.map((c) => c.article),
              similarity_score: cand.similarityScore,
              relevance_tier: relevanceTier,
              coverage_status: finalStatus,
              original_ai_status: originalAiStatus,
              validation_reasons: validationReasons,
              explanation: data.explanation,
              missing_information: missingItems,
              supporting_evidence: verifiedEvidence,
              model_confidence: data.confidence,
              is_primary: true,
            });
          }
        });
      });

      // Keep map lookup available for downstream checks
      void candidateByExtId;
    }

    return persisted;
  }
}
