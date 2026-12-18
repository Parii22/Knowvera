import express from 'express';
import cors from 'cors';
import { loadConfig } from './config/env.js';
import { createDatabase } from './db/database.js';
import { createAuthProvider } from './services/auth/AuthProvider.js';
import { AuditService } from './services/audit/AuditService.js';
import { WorkspaceService } from './services/workspaces/WorkspaceService.js';
import { createAuthMiddleware } from './middleware/authMiddleware.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createWorkspaceRouter } from './routes/workspaceRoutes.js';
import { TicketIngestionService } from './services/ingestion/TicketIngestionService.js';
import { ArticleIngestionService } from './services/ingestion/ArticleIngestionService.js';
import { createTicketRouter } from './routes/ticketRoutes.js';
import { createArticleRouter } from './routes/articleRoutes.js';
import { PromptService } from './services/prompts/PromptService.js';
import {
  createAIProviderManager,
  StructuredAiRunner,
} from './services/ai/AIProvider.js';
import { createVectorStore } from './services/vector/VectorStore.js';
import { ClusteringService } from './services/clustering/ClusteringService.js';
import { ClusterMergeService } from './services/clustering/ClusterMergeService.js';
import { CoverageEvaluationService } from './services/analysis/CoverageEvaluationService.js';
import { ArticleAuditService } from './services/analysis/ArticleAuditService.js';
import { PriorityScoringService } from './services/analysis/PriorityScoringService.js';
import { BriefService } from './services/briefs/BriefService.js';
import { ReviewService } from './services/reviews/ReviewService.js';
import { RepeatTicketService } from './services/metrics/RepeatTicketService.js';
import { AnalysisOrchestrator } from './services/analysis/AnalysisOrchestrator.js';
import { createAnalysisRouter } from './routes/analysisRoutes.js';
import { createPromptRouter } from './routes/promptRoutes.js';
import { createBriefRouter } from './routes/briefRoutes.js';
import { createReviewRouter } from './routes/reviewRoutes.js';
import { createMetricsRouter } from './routes/metricsRoutes.js';

export function createApp(configOverrides = {}) {
  const config = loadConfig(configOverrides);
  const db = createDatabase(config);
  const auditService = new AuditService(db);
  const authProvider = createAuthProvider({ config, db });
  const workspaceService = new WorkspaceService({ db, auditService, defaultConfig: config });
  const ticketService = new TicketIngestionService({ db, auditService });
  const articleService = new ArticleIngestionService({ db, auditService });

  const promptService = new PromptService({ db, auditService });
  const aiManager =
    configOverrides.aiManager ||
    createAIProviderManager({
      config,
      db,
      primaryProviderOverride: configOverrides.aiProvider || null,
      fallbackProviderOverride: configOverrides.fallbackAiProvider || null,
    });
  const aiProvider = aiManager.primary;
  const aiRunner = new StructuredAiRunner({ aiManager, promptService });
  const vectorStore = createVectorStore({ config, db });
  const clusteringService = new ClusteringService({
    db,
    vectorStore,
    aiProvider: aiManager,
    aiRunner,
  });
  const clusterMergeService = new ClusterMergeService({ db, auditService });
  const coverageService = new CoverageEvaluationService({ db, aiRunner });
  const articleAuditService = new ArticleAuditService({ db, aiRunner });
  const priorityService = new PriorityScoringService(db);
  const briefService = new BriefService({ db, aiRunner, auditService });
  const reviewService = new ReviewService({ db, auditService });
  const repeatTicketService = new RepeatTicketService({
    db,
    vectorStore,
    aiProvider: aiManager,
    auditService,
  });
  const orchestrator = new AnalysisOrchestrator({
    db,
    auditService,
    promptService,
    aiProvider: aiManager,
    aiRunner,
    vectorStore,
    clusteringService,
    coverageService,
    articleAuditService,
    priorityService,
  });
  const { requireAuth, requireWorkspace } = createAuthMiddleware({ authProvider, workspaceService });

  const app = express();
  app.use(
    cors({
      origin: config.frontendOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      dbProvider: config.dbProvider,
      authProvider: config.authProvider,
      aiProvider: aiManager.providerName,
      aiFallbackProvider: aiManager.fallback?.providerName || null,
      vectorStore: config.vectorStore,
    });
  });

  app.use('/api/auth', createAuthRouter({ authProvider, requireAuth }));
  app.use(
    '/api/workspaces',
    createWorkspaceRouter({ workspaceService, auditService, requireAuth, requireWorkspace })
  );
  app.use(
    '/api/tickets',
    createTicketRouter({
      ticketService,
      requireAuth,
      requireWorkspace,
      maxUploadFileBytes: config.maxUploadFileBytes,
    })
  );
  app.use(
    '/api/articles',
    createArticleRouter({
      articleService,
      requireAuth,
      requireWorkspace,
      maxUploadFileBytes: config.maxUploadFileBytes,
    })
  );
  app.use(
    '/api/analysis',
    createAnalysisRouter({ orchestrator, clusterMergeService, aiManager, requireAuth, requireWorkspace })
  );
  app.use(
    '/api/prompts',
    createPromptRouter({ promptService, aiRunner, requireAuth, requireWorkspace })
  );
  app.use(
    '/api/briefs',
    createBriefRouter({ briefService, requireAuth, requireWorkspace })
  );
  app.use(
    '/api/reviews',
    createReviewRouter({ reviewService, requireAuth, requireWorkspace })
  );
  app.use(
    '/api/metrics',
    createMetricsRouter({ repeatTicketService, requireAuth, requireWorkspace })
  );

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API route not found.' } });
  });

  app.use(errorHandler);

  return {
    app,
    db,
    config,
    services: {
      authProvider,
      workspaceService,
      auditService,
      ticketService,
      articleService,
      promptService,
      aiProvider,
      aiManager,
      aiRunner,
      vectorStore,
      clusteringService,
      coverageService,
      articleAuditService,
      priorityService,
      briefService,
      reviewService,
      repeatTicketService,
      orchestrator,
    },
  };
}
