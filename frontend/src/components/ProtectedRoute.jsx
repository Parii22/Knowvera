import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { KnowveraLogo } from './KnowveraLogo.jsx';

export function ProtectedRoute({ children, requireWorkspace = true }) {
  const { user, loading: authLoading } = useAuth();
  const { activeWorkspace, loading: wsLoading } = useWorkspace();
  const location = useLocation();

  if (authLoading || (requireWorkspace && wsLoading)) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F7F4D5] text-sm text-[#3B5748]">
        <KnowveraLogo tone="dark" size="lg" />
        <p className="text-xs tracking-wide uppercase text-[#5C7466]">
          Preparing your Knowvera intelligence workspace...
        </p>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (requireWorkspace && !activeWorkspace) {
    return <Navigate to="/workspaces" replace />;
  }

  return children;
}
