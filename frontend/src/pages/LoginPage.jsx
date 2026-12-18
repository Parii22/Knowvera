import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { KnowveraLogo } from '../components/KnowveraLogo.jsx';

const MARQUEE_PHRASE = 'KNOWVERA — KNOWVERA — KNOWVERA — KNOWVERA —';

const MARQUEE_ROWS = [
  { id: 'r1', speed: '', color: 'text-[#0A3323]/[0.08]', offset: 'pl-0' },
  { id: 'r2', speed: 'kv-marquee-track--slow', color: 'text-[#839958]/[0.20]', offset: 'pl-12' },
  { id: 'r3', speed: 'kv-marquee-track--mid', color: 'text-[#0A3323]/[0.075]', offset: 'pl-24' },
  { id: 'r4', speed: 'kv-marquee-track--slow', color: 'text-[#839958]/[0.17]', offset: 'pl-6' },
];

export function LoginPage() {
  const { user, login, register } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  if (user) {
    return <Navigate to="/workspaces" replace />;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!email.trim() || !password) {
      setError('Email and password are required.');
      return;
    }
    if (mode === 'register' && password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login({ email: email.trim(), password });
        navigate('/workspaces');
      } else {
        const res = await register({
          email: email.trim(),
          password,
          fullName: fullName.trim(),
        });
        if (res.requiresEmailConfirmation) {
          setNotice('Check your email to confirm your account before signing in.');
          setMode('login');
        } else {
          navigate('/workspaces');
        }
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#F7F4D5] px-4 py-10">
      {/* Continuous seamless RTL marquee backdrop (non-interactive) */}
      <div className="kv-marquee-stage" aria-hidden="true">
        {MARQUEE_ROWS.map((row) => (
          <div key={row.id} className="kv-marquee-row">
            <div className={`kv-marquee-track ${row.speed} ${row.offset}`}>
              <span className={`kv-marquee-phrase ${row.color}`}>
                {MARQUEE_PHRASE} {MARQUEE_PHRASE}
              </span>
              <span className={`kv-marquee-phrase ${row.color}`} aria-hidden="true">
                {MARQUEE_PHRASE} {MARQUEE_PHRASE}
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Subtle warm radial cushion behind the card for crisp legibility */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[1]"
        style={{
          background:
            'radial-gradient(circle at center, rgba(247, 244, 213, 0.88) 0%, rgba(247, 244, 213, 0.35) 55%, rgba(247, 244, 213, 0.08) 100%)',
        }}
      />

      {/* Foreground Authentication Card */}
      <div
        className="relative z-10 w-full max-w-md rounded-2xl border border-[#0A3323]/15 bg-[#FCFBF2]/95 p-8 sm:p-9 backdrop-blur-sm"
        style={{ boxShadow: 'var(--kv-shadow-modal)' }}
      >
        <div className="mb-6">
          <KnowveraLogo tone="dark" size="md" showTagline />
        </div>

        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-[#0A3323]">
            Welcome to Knowvera
          </h1>
          <p className="mt-1 text-sm text-[#5C7466]">
            Your knowledge intelligence workspace awaits.
          </p>
        </div>

        <div className="mb-6 flex rounded-xl border border-[#0A3323]/12 bg-[#EFECC9]/70 p-1 text-sm">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`flex-1 rounded-lg py-2 font-medium transition-all ${
              mode === 'login'
                ? 'bg-[#FCFBF2] text-[#0A3323] shadow-xs border border-[#0A3323]/10'
                : 'text-[#3B5748] hover:text-[#0A3323]'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`flex-1 rounded-lg py-2 font-medium transition-all ${
              mode === 'register'
                ? 'bg-[#FCFBF2] text-[#0A3323] shadow-xs border border-[#0A3323]/10'
                : 'text-[#3B5748] hover:text-[#0A3323]'
            }`}
          >
            Register
          </button>
        </div>

        {error && (
          <div className="kv-alert-error mb-4 px-3.5 py-2.5 text-sm">{error}</div>
        )}
        {notice && (
          <div className="kv-alert-success mb-4 px-3.5 py-2.5 text-sm">{notice}</div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Full Name
              </label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Support Ops Lead"
                className="kv-input w-full px-3.5 py-2.5 text-sm"
              />
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
              Email
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="kv-input w-full px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
              Password
            </label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="kv-input w-full px-3.5 py-2.5 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="kv-btn-primary mt-2 w-full px-4 py-2.5 text-sm"
          >
            {submitting
              ? 'Please wait...'
              : mode === 'login'
                ? 'Sign In'
                : 'Create Account'}
          </button>
        </form>

        <div className="mt-6 border-t border-[#0A3323]/10 pt-4 text-center text-xs text-[#5C7466]">
          Turn scattered knowledge into clear answers.
        </div>
      </div>
    </div>
  );
}
