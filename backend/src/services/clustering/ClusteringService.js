import crypto from 'node:crypto';
import { computeCentroid, cosineSimilarity } from '../vector/VectorStore.js';

/**
 * Connected-components + average-linkage cohesion refinement over cosine similarity.
 * Prevents single-link chaining from merging unrelated topics.
 */
export function clusterBySimilarity({ items, vectorMap, threshold = 0.78 }) {
  const n = items.length;
  if (n === 0) return [];

  // Build adjacency list above threshold
  const adj = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i += 1) {
    const vi = vectorMap.get(items[i].id);
    for (let j = i + 1; j < n; j += 1) {
      const vj = vectorMap.get(items[j].id);
      const sim = cosineSimilarity(vi, vj);
      if (sim >= threshold) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }

  // Connected components
  const visited = new Array(n).fill(false);
  const rawComponents = [];
  for (let i = 0; i < n; i += 1) {
    if (visited[i]) continue;
    const stack = [i];
    const comp = [];
    visited[i] = true;
    while (stack.length > 0) {
      const cur = stack.pop();
      comp.push(items[cur]);
      for (const nxt of adj[cur]) {
        if (!visited[nxt]) {
          visited[nxt] = true;
          stack.push(nxt);
        }
      }
    }
    rawComponents.push(comp);
  }

  // Refine any loose component where centroid similarity of a member falls below (threshold - 0.15)
  const refined = [];
  const minCentroidSim = Math.max(0.45, threshold - 0.15);

  for (const comp of rawComponents) {
    if (comp.length <= 2) {
      refined.push(comp);
      continue;
    }

    // Greedy seed-based cohesive partitioning inside large components
    const remaining = [...comp];
    while (remaining.length > 0) {
      const seed = remaining.shift();
      const seedVec = vectorMap.get(seed.id);
      const group = [seed];
      const keep = [];
      for (const cand of remaining) {
        const candVec = vectorMap.get(cand.id);
        const centroid = computeCentroid(group.map((g) => vectorMap.get(g.id)));
        if (cosineSimilarity(candVec, centroid) >= minCentroidSim || cosineSimilarity(candVec, seedVec) >= threshold) {
          group.push(cand);
        } else {
          keep.push(cand);
        }
      }
      refined.push(group);
      remaining.length = 0;
      remaining.push(...keep);
    }
  }

  return refined.sort((a, b) => b.length - a.length);
}

export class ClusteringService {
  constructor({ db, vectorStore, aiProvider, aiRunner }) {
    this.db = db;
    this.vectorStore = vectorStore;
    this.aiProvider = aiProvider;
    this.aiRunner = aiRunner;
  }

  async clusterTickets({ workspaceId, analysisRunId, tickets, similarityThreshold }) {
    if (!tickets || tickets.length === 0) return [];

    const vectorMap = await this.vectorStore.ensureTicketEmbeddings({
      workspaceId,
      tickets,
      aiProvider: this.aiProvider,
    });

    const rawGroups = clusterBySimilarity({
      items: tickets,
      vectorMap,
      threshold: similarityThreshold,
    });

    // Chunk large cohesive groups (> 12 tickets) and pack small sub-groups (<= 6 tickets)
    // up to 15 tickets / 5 sub-groups per batch so 110+ tickets finish in ~6-10 prompt calls.
    const MAX_GROUP_SIZE = 12;
    const largeGroups = rawGroups.filter((g) => g.length > 6);
    const smallGroups = rawGroups.filter((g) => g.length <= 6);
    const groupsToLabel = [];
    for (const g of largeGroups) {
      for (let i = 0; i < g.length; i += MAX_GROUP_SIZE) {
        groupsToLabel.push(g.slice(i, i + MAX_GROUP_SIZE));
      }
    }
    let currentBatch = [];
    let subGroupsInBatch = 0;
    for (const g of smallGroups) {
      if (
        (currentBatch.length + g.length > 15 || subGroupsInBatch >= 5) &&
        currentBatch.length > 0
      ) {
        groupsToLabel.push(currentBatch);
        currentBatch = [];
        subGroupsInBatch = 0;
      }
      currentBatch.push(...g);
      subGroupsInBatch += 1;
    }
    if (currentBatch.length > 0) {
      groupsToLabel.push(currentBatch);
    }

    const ticketByExternalId = new Map(tickets.map((t) => [t.external_ticket_id, t]));
    const assignedTicketIds = new Set();
    const persistedClusters = [];

    const concurrency = this.aiProvider?.providerName === 'mock' ? 1 : 4;
    const batchResults = new Array(groupsToLabel.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < groupsToLabel.length) {
        const idx = cursor;
        cursor += 1;
        const group = groupsToLabel[idx];
        const payload = {
          tickets: group.map((t) => ({
            ticket_id: t.external_ticket_id,
            subject: t.subject_redacted,
            category: t.category,
            created_at: t.ticket_created_at,
          })),
        };
        batchResults[idx] = await this.aiRunner.runPrompt({
          workspaceId,
          promptKey: 'topic_clustering',
          payload,
          analysisRunId,
          stageName: 'cluster_topics',
        });
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, groupsToLabel.length) }, () => worker())
    );

    for (const { data } of batchResults) {
      for (const aiCluster of data.clusters) {
        const validMemberTickets = aiCluster.ticket_ids
          .map((extId) => ticketByExternalId.get(extId))
          .filter((t) => t && !assignedTicketIds.has(t.id));

        if (validMemberTickets.length === 0) continue;

        for (const t of validMemberTickets) assignedTicketIds.add(t.id);

        const clusterId = crypto.randomUUID();
        const centroid = computeCentroid(validMemberTickets.map((t) => vectorMap.get(t.id)));

        this.db.transaction(() => {
          this.db.run(
            `INSERT INTO topic_clusters (
              id, workspace_id, analysis_run_id, topic_name, topic_description,
              representative_questions, relevant_keywords, ticket_frequency, confidence, is_outlier_bucket
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              clusterId,
              workspaceId,
              analysisRunId,
              aiCluster.topic_name,
              aiCluster.topic_description,
              JSON.stringify(aiCluster.representative_questions.slice(0, 5)),
              JSON.stringify(aiCluster.relevant_keywords || []),
              validMemberTickets.length,
              aiCluster.confidence,
              aiCluster.is_outlier_bucket ? 1 : 0,
            ]
          );

          for (const t of validMemberTickets) {
            const sim = cosineSimilarity(vectorMap.get(t.id), centroid);
            this.db.run(
              `INSERT INTO cluster_ticket_links (id, workspace_id, cluster_id, ticket_id, similarity_score)
               VALUES (?, ?, ?, ?, ?)`,
              [crypto.randomUUID(), workspaceId, clusterId, t.id, Number(sim.toFixed(4))]
            );
          }
        });

        persistedClusters.push({
          id: clusterId,
          topic_name: aiCluster.topic_name,
          topic_description: aiCluster.topic_description,
          representative_questions: aiCluster.representative_questions.slice(0, 5),
          relevant_keywords: aiCluster.relevant_keywords || [],
          ticket_frequency: validMemberTickets.length,
          confidence: aiCluster.confidence,
          is_outlier_bucket: Boolean(aiCluster.is_outlier_bucket),
          tickets: validMemberTickets,
          centroid,
        });
      }
    }

    // Ensure any ticket put in ambiguous_ticket_ids (or missed) is preserved in an explicit outlier bucket
    const unassigned = tickets.filter((t) => !assignedTicketIds.has(t.id));
    if (unassigned.length > 0) {
      const outlierId = crypto.randomUUID();
      const centroid = computeCentroid(unassigned.map((t) => vectorMap.get(t.id)));
      this.db.transaction(() => {
        this.db.run(
          `INSERT INTO topic_clusters (
            id, workspace_id, analysis_run_id, topic_name, topic_description,
            representative_questions, relevant_keywords, ticket_frequency, confidence, is_outlier_bucket
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          [
            outlierId,
            workspaceId,
            analysisRunId,
            'Ambiguous / Miscellaneous Inquiries',
            'Tickets that were too brief or unique to form a cohesive recurring topic.',
            JSON.stringify(unassigned.slice(0, 5).map((t) => t.subject_redacted)),
            JSON.stringify([]),
            unassigned.length,
            0.4,
          ]
        );
        for (const t of unassigned) {
          this.db.run(
            `INSERT INTO cluster_ticket_links (id, workspace_id, cluster_id, ticket_id, similarity_score)
             VALUES (?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(),
              workspaceId,
              outlierId,
              t.id,
              Number(cosineSimilarity(vectorMap.get(t.id), centroid).toFixed(4)),
            ]
          );
        }
      });
      persistedClusters.push({
        id: outlierId,
        topic_name: 'Ambiguous / Miscellaneous Inquiries',
        topic_description:
          'Tickets that were too brief or unique to form a cohesive recurring topic.',
        representative_questions: unassigned.slice(0, 5).map((t) => t.subject_redacted),
        relevant_keywords: [],
        ticket_frequency: unassigned.length,
        confidence: 0.4,
        is_outlier_bucket: true,
        tickets: unassigned,
        centroid,
      });
    }

    return persistedClusters;
  }
}
