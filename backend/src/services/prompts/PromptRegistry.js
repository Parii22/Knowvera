import { z } from 'zod';

export const TopicClusteringOutputSchema = z.object({
  clusters: z.array(
    z.object({
      topic_name: z.string().min(2),
      topic_description: z.string().min(5),
      representative_questions: z.array(z.string().min(1)).min(1),
      ticket_ids: z.array(z.string().min(1)).min(1),
      frequency: z.number().int().min(1),
      confidence: z.number().min(0).max(1),
      relevant_keywords: z.array(z.string()).default([]),
      is_outlier_bucket: z.boolean().optional().default(false),
    })
  ),
  ambiguous_ticket_ids: z.array(z.string()).optional().default([]),
});

export const ArticleCoverageOutputSchema = z.object({
  coverage_status: z.enum(['COVERED', 'PARTIALLY_COVERED', 'MISSING', 'NEEDS_REVIEW']),
  matched_articles: z.array(
    z.object({
      article_id: z.string().min(1),
      relevance: z.enum(['relevant', 'partially_relevant', 'irrelevant']),
      covers_intent: z.boolean(),
      notes: z.string().min(1),
    })
  ),
  explanation: z.string().min(5),
  supporting_evidence: z.array(
    z.object({
      article_id: z.string().min(1),
      excerpt: z.string().min(1),
    })
  ),
  missing_information: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1),
});

export const ContradictionStalenessOutputSchema = z.object({
  findings: z.array(
    z.object({
      finding_type: z.enum([
        'age_based_suggestion',
        'potential_inconsistency',
        'evidence_backed_contradiction',
        'confirmed_outdated',
        'duplicate_overlap',
      ]),
      article_ids: z.array(z.string().min(1)).min(1),
      summary: z.string().min(5),
      conflicting_passages: z.array(
        z.object({
          article_id: z.string().min(1),
          excerpt: z.string().min(1),
        })
      ),
      recommended_action: z.string().min(3),
      confidence: z.number().min(0).max(1),
      requires_human_review: z.boolean(),
    })
  ),
});

export const ArticleBriefOutputSchema = z.object({
  brief_type: z.enum(['new_article', 'update_existing']),
  title: z.string().min(3),
  problem_statement: z.string().min(5),
  target_intent: z.string().min(5),
  example_questions: z.array(z.string()).min(1),
  outline: z.array(
    z.object({
      heading: z.string().min(1),
      notes: z.string().min(1),
    })
  ).min(1),
  headings: z.array(z.string().min(1)).min(1),
  missing_information: z.array(z.string()).default([]),
  related_articles: z.array(
    z.object({
      article_id: z.string(),
      title: z.string(),
      relationship: z.string(),
    })
  ).default([]),
  ticket_evidence: z.array(z.string()).min(1),
  keywords: z.array(z.string()).default([]),
  content_owner: z.string().default('NEEDS_HUMAN_INPUT'),
  draft_status: z.literal('draft').default('draft'),
});

export const DEFAULT_PROMPTS = [
  {
    prompt_key: 'topic_clustering',
    version: '1.0.0',
    name: 'Topic Clustering & Intent Labeling',
    system_instruction:
      'You are a customer support analytics specialist. Analyze anonymized customer support ticket subjects and identify recurring customer problems. Group questions by underlying intent, not superficial keyword overlap. Preserve exact original ticket IDs, calculate frequency strictly from the supplied records, isolate ambiguous questions separately, and never invent tickets or counts. Return ONLY a JSON object matching this exact schema: { "clusters": [{ "topic_name": string, "topic_description": string, "representative_questions": string[], "ticket_ids": string[], "frequency": integer, "confidence": number (0 to 1), "relevant_keywords": string[], "is_outlier_bucket": boolean }], "ambiguous_ticket_ids": string[] }.',
    user_template:
      'Analyze the supplied pre-clustered anonymized ticket group and verify intent coherence. Split unrelated questions into separate clusters or ambiguous_ticket_ids.\nInput JSON:\n{{payload}}',
    input_schema: {
      type: 'object',
      required: ['tickets'],
      properties: {
        tickets: {
          type: 'array',
          items: { type: 'object', required: ['ticket_id', 'subject'] },
        },
      },
    },
    output_schema: {
      type: 'object',
      required: ['clusters'],
      properties: {
        clusters: { type: 'array' },
        ambiguous_ticket_ids: { type: 'array' },
      },
    },
    zodSchema: TopicClusteringOutputSchema,
  },
  {
    prompt_key: 'article_coverage',
    version: '1.0.0',
    name: 'Article Coverage Assessment',
    system_instruction:
      'You are a knowledge-base quality analyst. Evaluate whether supplied knowledge-base articles sufficiently answer a customer topic. Compare actual customer intent with actual article content. Treat semantic similarity only as candidate relevance, never as proof of coverage. Distinguish COVERED, PARTIALLY_COVERED, MISSING, and NEEDS_REVIEW. Provide verbatim supporting_evidence excerpts from supplied articles, list missing_information explicitly, and never claim an article contains information that is absent. Return ONLY a JSON object matching this exact schema: { "coverage_status": "COVERED"|"PARTIALLY_COVERED"|"MISSING"|"NEEDS_REVIEW", "matched_articles": [{ "article_id": string, "relevance": "relevant"|"partially_relevant"|"irrelevant", "covers_intent": boolean, "notes": string }], "explanation": string, "supporting_evidence": [{ "article_id": string, "excerpt": string }], "missing_information": string[], "confidence": number (0 to 1) }.',
    user_template:
      'Assess knowledge-base coverage for this customer topic against candidate articles.\nInput JSON:\n{{payload}}',
    input_schema: {
      type: 'object',
      required: ['topic', 'candidate_articles'],
    },
    output_schema: {
      type: 'object',
      required: [
        'coverage_status',
        'matched_articles',
        'explanation',
        'supporting_evidence',
        'missing_information',
        'confidence',
      ],
    },
    zodSchema: ArticleCoverageOutputSchema,
  },
  {
    prompt_key: 'contradiction_staleness',
    version: '1.0.0',
    name: 'Contradiction & Staleness Analysis',
    system_instruction:
      'You are a documentation quality auditor. Compare supplied knowledge-base articles to identify conflicting instructions, inconsistent factual values (such as timelines, limits, or procedures), overlapping duplicates, and potentially outdated content. Distinguish old modification dates (age_based_suggestion) from proven factual contradictions (evidence_backed_contradiction). Cite verbatim conflicting passages, never invent company policies, and flag uncertain cases with requires_human_review=true. Return ONLY a JSON object matching this exact schema: { "findings": [{ "finding_type": "age_based_suggestion"|"potential_inconsistency"|"evidence_backed_contradiction"|"confirmed_outdated"|"duplicate_overlap", "article_ids": string[], "summary": string, "conflicting_passages": [{ "article_id": string, "excerpt": string }], "recommended_action": string, "confidence": number (0 to 1), "requires_human_review": boolean }] }.',
    user_template:
      'Audit the supplied knowledge-base articles for contradictions, overlaps, and staleness.\nInput JSON:\n{{payload}}',
    input_schema: {
      type: 'object',
      required: ['articles', 'reference_date'],
    },
    output_schema: {
      type: 'object',
      required: ['findings'],
    },
    zodSchema: ContradictionStalenessOutputSchema,
  },
  {
    prompt_key: 'article_brief',
    version: '1.0.0',
    name: 'Grounded Article Brief Generation',
    system_instruction:
      'You are a professional technical documentation strategist. Create a structured content brief for an approved knowledge-base gap using verified topic clusters, customer questions, approved articles, and identified missing information. Recommend update_existing for partially covered topics to avoid duplication. NEVER invent refund timelines, payment policies, pricing, SLAs, legal commitments, or product capabilities; mark unavailable policy facts explicitly as NEEDS_HUMAN_INPUT. Always keep draft_status="draft". Return ONLY a JSON object matching this exact schema: { "brief_type": "new_article"|"update_existing", "title": string, "problem_statement": string, "target_intent": string, "example_questions": string[], "outline": [{ "heading": string, "notes": string }], "headings": string[], "missing_information": string[], "related_articles": [{ "article_id": string, "title": string, "relationship": string }], "ticket_evidence": string[], "keywords": string[], "content_owner": string, "draft_status": "draft" }.',
    user_template:
      'Generate a grounded article brief for this knowledge gap.\nInput JSON:\n{{payload}}',
    input_schema: {
      type: 'object',
      required: ['gap', 'topic', 'related_articles'],
    },
    output_schema: {
      type: 'object',
      required: [
        'brief_type',
        'title',
        'problem_statement',
        'target_intent',
        'example_questions',
        'outline',
        'headings',
        'missing_information',
        'ticket_evidence',
        'draft_status',
      ],
    },
    zodSchema: ArticleBriefOutputSchema,
  },
];

export const SCHEMA_BY_PROMPT_KEY = Object.fromEntries(
  DEFAULT_PROMPTS.map((p) => [p.prompt_key, p.zodSchema])
);
