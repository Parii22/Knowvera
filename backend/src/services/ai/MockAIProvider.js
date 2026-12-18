const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for', 'from',
  'how', 'i', 'if', 'in', 'is', 'it', 'me', 'my', 'not', 'of', 'on', 'or', 'our', 'please',
  'the', 'this', 'to', 'unable', 'up', 'we', 'what', 'when', 'where', 'why', 'with', 'you', 'your',
]);

// Domain semantic subspaces so paraphrased support tickets cluster accurately
// without superficial keyword matching alone, while unrelated topics stay orthogonal.
const SEMANTIC_CONCEPTS = [
  ['2fa', 'two', 'factor', 'authenticator', 'mfa', 'totp', 'otp', 'verification', 'code', 'backup', 'locked'],
  ['password', 'reset', 'forgot', 'login', 'signin', 'sign', 'credentials', 'sso', 'saml', 'oauth'],
  ['invoice', 'vat', 'receipt', 'tax', 'billing', 'pdf', 'download', 'statement', 'ein'],
  ['refund', 'chargeback', 'credit', 'reimburse', 'money', 'overcharged', 'duplicate', 'charge', 'cancel', 'cancellation'],
  ['card', 'payment', 'declined', 'stripe', 'ach', 'wire', 'sepa', 'checkout', 'method'],
  ['api', 'webhook', 'webhooks', 'key', 'token', 'rate', 'limit', '429', 'endpoint', 'sdk', 'payload'],
  ['export', 'csv', 'report', 'reports', 'analytics', 'dashboard', 'audit', 'download'],
  ['role', 'roles', 'permission', 'permissions', 'rbac', 'admin', 'member', 'invite', 'seat', 'seats'],
  ['mobile', 'ios', 'android', 'app', 'crash', 'crashing', 'freeze', 'push', 'notification'],
  ['plan', 'upgrade', 'downgrade', 'pricing', 'tier', 'enterprise', 'trial', 'subscription'],
  ['shipping', 'delivery', 'tracking', 'package', 'shipment', 'customs', 'courier'],
  ['privacy', 'gdpr', 'delete', 'deletion', 'data', 'retention', 'anonymize', 'compliance'],
];

const EMBEDDING_DIMS = 128;

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function hashIndex(str, mod) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % mod;
}

function l2Normalize(vec) {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

/**
 * Deterministic semantic AI provider for local development and automated tests.
 * Never hardcodes dashboard results: processes actual supplied tickets, articles, and clusters.
 */
export class MockAIProvider {
  constructor({ model = 'mock-gemini-local', embeddingModel = 'mock-embedding-local' } = {}) {
    this.providerName = 'mock';
    this.modelName = model;
    this.embeddingModel = embeddingModel;
    this.scriptedResponses = [];
  }

  /** Test hook to simulate malformed JSON, missing fields, or transient provider errors */
  enqueueMockResponse(fnOrValue) {
    this.scriptedResponses.push(fnOrValue);
  }

  async embedTexts(texts) {
    return (texts || []).map((text) => {
      const vec = new Array(EMBEDDING_DIMS).fill(0);
      const tokens = tokenize(text);

      // First 24 dims: domain concept subspaces (weighted strongly for semantic intent)
      for (const tok of tokens) {
        for (let cIdx = 0; cIdx < SEMANTIC_CONCEPTS.length; cIdx += 1) {
          if (SEMANTIC_CONCEPTS[cIdx].includes(tok)) {
            vec[cIdx * 2] += 3.0;
            vec[cIdx * 2 + 1] += 1.5;
          }
        }
        // Remaining dims: hashed token + bigram projections
        const idx = 24 + hashIndex(tok, EMBEDDING_DIMS - 24);
        vec[idx] += 1.0;
      }

      for (let i = 0; i < tokens.length - 1; i += 1) {
        const bigram = `${tokens[i]}_${tokens[i + 1]}`;
        const idx = 24 + hashIndex(bigram, EMBEDDING_DIMS - 24);
        vec[idx] += 1.25;
      }

      return l2Normalize(vec);
    });
  }

  async generateStructuredJSON({ promptKey, payload }) {
    if (this.scriptedResponses.length > 0) {
      const next = this.scriptedResponses.shift();
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next(payload) : next;
    }

    switch (promptKey) {
      case 'topic_clustering':
        return JSON.stringify(this._handleClustering(payload));
      case 'article_coverage':
        return JSON.stringify(this._handleCoverage(payload));
      case 'contradiction_staleness':
        return JSON.stringify(this._handleContradictions(payload));
      case 'article_brief':
        return JSON.stringify(this._handleBrief(payload));
      default:
        throw new Error(`Unsupported promptKey in MockAIProvider: ${promptKey}`);
    }
  }

  _handleClustering(payload) {
    const tickets = payload?.tickets || [];
    if (tickets.length === 0) {
      return { clusters: [], ambiguous_ticket_ids: [] };
    }

    // Group by dominant semantic concept if tickets span unrelated concepts
    const buckets = new Map();
    const ambiguous = [];

    for (const t of tickets) {
      const tokens = tokenize(t.subject);
      if (tokens.length < 2) {
        ambiguous.push(t.ticket_id);
        continue;
      }
      let bestConcept = -1;
      let bestScore = 0;
      for (let i = 0; i < SEMANTIC_CONCEPTS.length; i += 1) {
        const hits = tokens.filter((tok) => SEMANTIC_CONCEPTS[i].includes(tok)).length;
        if (hits > bestScore) {
          bestScore = hits;
          bestConcept = i;
        }
      }
      const key = bestConcept >= 0 ? `concept_${bestConcept}` : `misc_${tokens[0]}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(t);
    }

    const clusters = [];
    for (const [, group] of buckets.entries()) {
      const freqMap = new Map();
      for (const item of group) {
        for (const tok of tokenize(item.subject)) {
          freqMap.set(tok, (freqMap.get(tok) || 0) + 1);
        }
      }
      const keywords = [...freqMap.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([w]) => w);

      const titleWords = keywords.slice(0, 3).map((w) => w.charAt(0).toUpperCase() + w.slice(1));
      const topicName =
        titleWords.length > 0 ? `${titleWords.join(' ')} Issues` : 'General Support Inquiry';

      const uniqueReps = [...new Set(group.map((g) => g.subject))].slice(0, 4);
      const confidence = group.length >= 3 ? 0.86 : group.length === 2 ? 0.74 : 0.62;

      clusters.push({
        topic_name: topicName,
        topic_description: `Recurring customer questions related to ${keywords.join(', ') || topicName} (${group.length} ticket(s)).`,
        representative_questions: uniqueReps,
        ticket_ids: group.map((g) => g.ticket_id),
        frequency: group.length,
        confidence,
        relevant_keywords: keywords,
        is_outlier_bucket: group.length === 1 && tickets.length > 2,
      });
    }

    return { clusters, ambiguous_ticket_ids: ambiguous };
  }

  _handleCoverage(payload) {
    const topic = payload?.topic || {};
    const candidates = payload?.candidate_articles || [];
    const questions = topic.representative_questions || [];
    const topicTokens = new Set([
      ...(topic.relevant_keywords || []).flatMap((k) => tokenize(k)),
      ...questions.flatMap((q) => tokenize(q)),
    ]);

    if (candidates.length === 0) {
      return {
        coverage_status: 'MISSING',
        matched_articles: [],
        explanation:
          'No candidate knowledge-base articles met the similarity threshold for this customer topic.',
        supporting_evidence: [],
        missing_information: [
          `Step-by-step resolution guide for: ${questions[0] || topic.topic_name}`,
        ],
        confidence: 0.9,
      };
    }

    const evaluations = candidates.map((art) => {
      const content = String(art.content || '');
      const titleTokens = new Set(tokenize(art.title));
      const bodyTokens = new Set(tokenize(content));
      const combined = new Set([...titleTokens, ...bodyTokens]);

      let overlap = 0;
      for (const tok of topicTokens) {
        if (combined.has(tok)) overlap += 1;
      }
      const recall = topicTokens.size > 0 ? overlap / topicTokens.size : 0;

      // Detect partial coverage hints (e.g., short/stub article or questions asking specifics absent from body)
      const lowerBody = content.toLowerCase();
      const missingDetails = [];
      for (const q of questions) {
        const qTokens = tokenize(q).filter((tok) => !bodyTokens.has(tok));
        const specificMissing = qTokens.filter((tok) =>
          ['vat', 'sso', 'backup', 'recovery', 'webhook', '429', 'retry', 'refund', 'export', 'csv', 'bulk', 'timeout', 'rotate', 'expired', 'saml', 'android', 'ios'].includes(tok)
        );
        if (specificMissing.length > 0) {
          missingDetails.push(
            `Question "${q}" asks about ${specificMissing.join(', ')} which is not addressed in "${art.title}".`
          );
        }
      }

      const sentences = content.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 10);
      const bestSentence =
        sentences.find((s) => tokenize(s).some((tok) => topicTokens.has(tok))) ||
        sentences[0] ||
        content.slice(0, 140);

      const sim = art.similarity_score ?? 0;
      const sharedConcept = SEMANTIC_CONCEPTS.some(
        (concept) =>
          concept.some((w) => topicTokens.has(w)) && concept.some((w) => combined.has(w))
      );
      const isRelevant =
        (recall >= 0.2 && sim >= 0.3) ||
        (overlap >= 1 && sim >= 0.45) ||
        (sharedConcept && sim >= 0.48);
      const isStub = content.trim().length < 90;
      const coversFully =
        isRelevant &&
        recall >= 0.45 &&
        missingDetails.length === 0 &&
        !isStub &&
        !lowerBody.includes('todo') &&
        !lowerBody.includes('coming soon');

      return {
        art,
        recall,
        isRelevant,
        coversFully,
        missingDetails,
        bestSentence: bestSentence.trim().slice(0, 240),
      };
    });

    const best = evaluations.sort((a, b) => b.recall - a.recall)[0];
    const matchedArticles = evaluations.map((e) => ({
      article_id: e.art.article_id,
      relevance: e.coversFully ? 'relevant' : e.isRelevant ? 'partially_relevant' : 'irrelevant',
      covers_intent: e.coversFully,
      notes: e.coversFully
        ? `Article "${e.art.title}" directly addresses the customer intent.`
        : e.isRelevant
          ? `Article "${e.art.title}" is related but misses key details.`
          : `Article "${e.art.title}" is not directly applicable despite vector similarity.`,
    }));

    if (best.coversFully) {
      return {
        coverage_status: 'COVERED',
        matched_articles: matchedArticles,
        explanation: `Existing article "${best.art.title}" adequately answers the core questions in "${topic.topic_name}".`,
        supporting_evidence: [{ article_id: best.art.article_id, excerpt: best.bestSentence }],
        missing_information: [],
        confidence: 0.87,
      };
    }

    if (best.isRelevant) {
      const missing =
        best.missingDetails.length > 0
          ? best.missingDetails
          : [`Additional troubleshooting steps and edge cases for "${topic.topic_name}".`];
      return {
        coverage_status: 'PARTIALLY_COVERED',
        matched_articles: matchedArticles,
        explanation: `Article "${best.art.title}" addresses part of "${topic.topic_name}", but leaves specific customer questions unanswered.`,
        supporting_evidence: [{ article_id: best.art.article_id, excerpt: best.bestSentence }],
        missing_information: missing,
        confidence: 0.82,
      };
    }

    if ((best.art.similarity_score ?? 0) >= 0.55) {
      return {
        coverage_status: 'NEEDS_REVIEW',
        matched_articles: matchedArticles,
        explanation: `Candidate article "${best.art.title}" has moderate similarity (${(
          best.art.similarity_score ?? 0
        ).toFixed(2)}) but low factual intent overlap; human review is required.`,
        supporting_evidence: [{ article_id: best.art.article_id, excerpt: best.bestSentence }],
        missing_information: [`Confirm whether "${best.art.title}" covers "${topic.topic_name}".`],
        confidence: 0.52,
      };
    }

    return {
      coverage_status: 'MISSING',
      matched_articles: matchedArticles,
      explanation: `None of the retrieved candidate articles adequately answer "${topic.topic_name}".`,
      supporting_evidence: [],
      missing_information: [
        `New documentation needed covering: ${questions.slice(0, 3).join('; ') || topic.topic_name}`,
      ],
      confidence: 0.88,
    };
  }

  _handleContradictions(payload) {
    const articles = payload?.articles || [];
    const refDate = new Date(payload?.reference_date || Date.now());
    const findings = [];

    // 1. Age-based maintenance suggestion (never mark factually outdated solely on age!)
    for (const art of articles) {
      const updated = new Date(art.last_updated);
      const ageDays = Math.floor((refDate - updated) / (1000 * 60 * 60 * 24));
      if (ageDays > 365) {
        findings.push({
          finding_type: 'age_based_suggestion',
          article_ids: [art.article_id],
          summary: `Article "${art.title}" was last updated ${ageDays} days ago (${art.last_updated?.slice(
            0,
            10
          )}). Age alone does not prove factual inaccuracy, so a routine accuracy review is suggested.`,
          conflicting_passages: [
            {
              article_id: art.article_id,
              excerpt: String(art.content || '').slice(0, 180),
            },
          ],
          recommended_action: 'Schedule SME review to confirm procedures are still current.',
          confidence: 0.72,
          requires_human_review: true,
        });
      }

      // Deprecated/legacy cues in text
      if (/\b(legacy v1|deprecated|no longer supported|2022 interface|old portal)\b/i.test(art.content)) {
        findings.push({
          finding_type: 'confirmed_outdated',
          article_ids: [art.article_id],
          summary: `Article "${art.title}" references deprecated/legacy product workflows that require human verification and update.`,
          conflicting_passages: [
            {
              article_id: art.article_id,
              excerpt: String(art.content || '').slice(0, 200),
            },
          ],
          recommended_action: 'Update article content to reflect current workflow or archive if retired.',
          confidence: 0.84,
          requires_human_review: true,
        });
      }
    }

    // 2. Pairwise numeric/policy contradiction detection (e.g. different day counts / limits in same category)
    const numericPolicyRegex = /\b(\d+)\s*(days?|hours?|minutes?|requests?|mb|gb|%)\b/gi;
    for (let i = 0; i < articles.length; i += 1) {
      for (let j = i + 1; j < articles.length; j += 1) {
        const a = articles[i];
        const b = articles[j];
        const aTokens = new Set(tokenize(`${a.title} ${a.content}`));
        const bTokens = new Set(tokenize(`${b.title} ${b.content}`));
        const shared = [...aTokens].filter((t) => bTokens.has(t));
        const union = new Set([...aTokens, ...bTokens]).size || 1;
        const jaccard = shared.length / union;

        if (a.category === b.category && jaccard >= 0.15) {
          const aMatches = [...String(a.content).matchAll(numericPolicyRegex)].map((m) => ({
            num: m[1],
            unit: m[2].toLowerCase().replace(/s$/, ''),
            phrase: m[0],
          }));
          const bMatches = [...String(b.content).matchAll(numericPolicyRegex)].map((m) => ({
            num: m[1],
            unit: m[2].toLowerCase().replace(/s$/, ''),
            phrase: m[0],
          }));

          const conflict = aMatches.find((am) =>
            bMatches.some((bm) => bm.unit === am.unit && bm.num !== am.num)
          );
          if (conflict) {
            const partner = bMatches.find((bm) => bm.unit === conflict.unit && bm.num !== conflict.num);
            findings.push({
              finding_type: 'evidence_backed_contradiction',
              article_ids: [a.article_id, b.article_id],
              summary: `Conflicting policy values detected between "${a.title}" (${conflict.phrase}) and "${b.title}" (${partner.phrase}) in category ${a.category}.`,
              conflicting_passages: [
                { article_id: a.article_id, excerpt: String(a.content).slice(0, 200) },
                { article_id: b.article_id, excerpt: String(b.content).slice(0, 200) },
              ],
              recommended_action:
                'Verify the authoritative policy value with product/legal owner and align both articles.',
              confidence: 0.89,
              requires_human_review: true,
            });
          } else if (jaccard >= 0.48) {
            findings.push({
              finding_type: 'duplicate_overlap',
              article_ids: [a.article_id, b.article_id],
              summary: `Articles "${a.title}" and "${b.title}" cover substantially overlapping content (${Math.round(
                jaccard * 100
              )}% lexical overlap).`,
              conflicting_passages: [
                { article_id: a.article_id, excerpt: String(a.content).slice(0, 160) },
                { article_id: b.article_id, excerpt: String(b.content).slice(0, 160) },
              ],
              recommended_action: 'Consider consolidating overlapping sections to prevent future drift.',
              confidence: 0.78,
              requires_human_review: true,
            });
          }
        }
      }
    }

    return { findings };
  }

  _handleBrief(payload) {
    const gap = payload?.gap || {};
    const topic = payload?.topic || {};
    const related = payload?.related_articles || [];
    const isPartial = gap.coverage_status === 'PARTIALLY_COVERED' && related.length > 0;
    const questions = (topic.representative_questions || []).slice(0, 5);
    const missing = (gap.missing_information || []).length > 0
      ? gap.missing_information
      : ['NEEDS_HUMAN_INPUT: Specify exact policy rules, timelines, or product limitations.'];

    // Never invent policies, timelines, pricing, or SLAs
    const safeMissing = missing.map((m) =>
      m.includes('NEEDS_HUMAN_INPUT') ? m : `NEEDS_HUMAN_INPUT: ${m}`
    );

    const headings = isPartial
      ? [
          'Overview of Existing Guidance',
          'Missing Scenarios & Edge Cases (NEEDS_HUMAN_INPUT)',
          'Step-by-Step Resolution',
          'Related Troubleshooting & Escalation',
        ]
      : [
          'When This Applies',
          'Prerequisites & Account Requirements (NEEDS_HUMAN_INPUT)',
          'Step-by-Step Instructions',
          'Policy Limits & Timelines (NEEDS_HUMAN_INPUT)',
          'Troubleshooting Common Errors',
        ];

    return {
      brief_type: isPartial ? 'update_existing' : 'new_article',
      title: isPartial
        ? `Update "${related[0].title}" to cover ${topic.topic_name}`
        : `How to Resolve ${topic.topic_name}`,
      problem_statement: `Customers submitted ${topic.ticket_frequency || questions.length} support tickets regarding "${topic.topic_name}", and current coverage is ${gap.coverage_status || 'MISSING'}.`,
      target_intent:
        topic.topic_description || `Enable self-service resolution for ${topic.topic_name}.`,
      example_questions: questions.length > 0 ? questions : [topic.topic_name || 'Customer inquiry'],
      outline: headings.map((h) => ({
        heading: h,
        notes: h.includes('NEEDS_HUMAN_INPUT')
          ? 'NEEDS_HUMAN_INPUT: Subject matter expert must supply verified company policy/details.'
          : `Address customer questions observed in ticket cluster "${topic.topic_name}".`,
      })),
      headings,
      missing_information: safeMissing,
      related_articles: related.map((a) => ({
        article_id: a.article_id || a.external_article_id,
        title: a.title,
        relationship: isPartial ? 'primary_article_to_update' : 'related_reference',
      })),
      ticket_evidence:
        questions.length > 0
          ? questions.map((q) => `Anonymized ticket subject: "${q}"`)
          : ['Anonymized ticket evidence from cluster'],
      keywords: topic.relevant_keywords || [],
      content_owner: related[0]?.owner || 'NEEDS_HUMAN_INPUT',
      draft_status: 'draft',
    };
  }
}
