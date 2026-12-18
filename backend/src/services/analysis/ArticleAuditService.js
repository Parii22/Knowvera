export class ArticleAuditService {
  constructor({ db, aiRunner }) {
    this.db = db;
    this.aiRunner = aiRunner;
  }

  async auditArticles({ workspaceId, analysisRunId = null, articles }) {
    const active = (articles || []).filter((a) => a.status !== 'archived');
    if (active.length === 0) return [];

    // Keep same-category articles together while packing smaller categories into <= 12-article batches
    // so 22 articles require only 2-3 audit calls instead of 6-8 separate per-category calls.
    const batches = [];
    if (active.length <= 12) {
      batches.push(active);
    } else {
      const byCategory = new Map();
      for (const a of active) {
        if (!byCategory.has(a.category)) byCategory.set(a.category, []);
        byCategory.get(a.category).push(a);
      }
      let current = [];
      for (const group of byCategory.values()) {
        if (current.length > 0 && current.length + group.length > 12) {
          batches.push(current);
          current = [];
        }
        current.push(...group);
      }
      if (current.length > 0) batches.push(current);
    }

    const articleByExtId = new Map(active.map((a) => [a.external_article_id, a]));
    const allFindings = [];
    const seenKeys = new Set();

    const concurrency = this.aiRunner?.aiManager?.providerName === 'mock' ? 1 : 2;
    const batchResults = new Array(batches.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < batches.length) {
        const idx = cursor;
        cursor += 1;
        const batch = batches[idx];
        const payload = {
          reference_date: new Date().toISOString(),
          articles: batch.map((a) => ({
            article_id: a.external_article_id,
            title: a.title,
            category: a.category,
            last_updated: a.last_updated,
            status: a.status,
            content: a.content,
          })),
        };
        batchResults[idx] = await this.aiRunner.runPrompt({
          workspaceId,
          promptKey: 'contradiction_staleness',
          payload,
          analysisRunId,
          stageName: 'audit_articles',
        });
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, batches.length) }, () => worker())
    );

    for (const { data } of batchResults) {
      for (const finding of data.findings || []) {
        const resolvedArticles = (finding.article_ids || [])
          .map((extId) => articleByExtId.get(extId))
          .filter(Boolean);
        if (resolvedArticles.length === 0) continue;

        const dedupKey = `${finding.finding_type}:${resolvedArticles
          .map((a) => a.id)
          .sort()
          .join(',')}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        allFindings.push({
          ...finding,
          primaryArticle: resolvedArticles[0],
          resolvedArticles,
        });
      }
    }

    return allFindings;
  }
}
