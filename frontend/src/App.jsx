import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext.jsx';
import { WorkspaceProvider } from './context/WorkspaceContext.jsx';
import { ProtectedRoute } from './components/ProtectedRoute.jsx';
import { AppShell } from './layouts/AppShell.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { WorkspacesPage } from './pages/WorkspacesPage.jsx';
import { DashboardPage } from './pages/DashboardPage.jsx';
import { SettingsPage } from './pages/SettingsPage.jsx';
import { TicketImportsPage } from './pages/TicketImportsPage.jsx';
import { KnowledgeBasePage } from './pages/KnowledgeBasePage.jsx';
import { AnalysisRunsPage } from './pages/AnalysisRunsPage.jsx';
import { TopicClustersPage } from './pages/TopicClustersPage.jsx';
import { ArticleMappingDetailsPage } from './pages/ArticleMappingDetailsPage.jsx';
import { OutdatedContradictoryPage } from './pages/OutdatedContradictoryPage.jsx';
import { KnowledgeGapReportPage } from './pages/KnowledgeGapReportPage.jsx';
import { ArticleBriefEditorPage } from './pages/ArticleBriefEditorPage.jsx';
import { PromptManagementPage } from './pages/PromptManagementPage.jsx';
import { HumanReviewQueuePage } from './pages/HumanReviewQueuePage.jsx';
import { PerformanceTrackingPage } from './pages/PerformanceTrackingPage.jsx';

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <WorkspaceProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              path="/workspaces"
              element={
                <ProtectedRoute requireWorkspace={false}>
                  <WorkspacesPage />
                </ProtectedRoute>
              }
            />
            <Route
              element={
                <ProtectedRoute>
                  <AppShell />
                </ProtectedRoute>
              }
            >
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/tickets" element={<TicketImportsPage />} />
              <Route path="/knowledge-base" element={<KnowledgeBasePage />} />
              <Route path="/analysis-runs" element={<AnalysisRunsPage />} />
              <Route path="/clusters" element={<TopicClustersPage />} />
              <Route path="/mappings" element={<ArticleMappingDetailsPage />} />
              <Route path="/maintenance" element={<OutdatedContradictoryPage />} />
              <Route path="/gaps" element={<KnowledgeGapReportPage />} />
              <Route path="/review-queue" element={<HumanReviewQueuePage />} />
              <Route path="/briefs" element={<ArticleBriefEditorPage />} />
              <Route path="/performance" element={<PerformanceTrackingPage />} />
              <Route path="/prompts" element={<PromptManagementPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </WorkspaceProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
