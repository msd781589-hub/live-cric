import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Icon } from '../components/Icons';
import type { User } from '../lib/types';

export function Login() {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next') || '';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Enter your e-mail address and password.');
      return;
    }
    setSubmitting(true);
    try {
      const data = await api<{ user: User }>('/api/auth/login', {
        method: 'POST',
        body: { email: email.trim(), password },
      });
      setUser(data.user);
      if (next && next.startsWith('/') && !next.startsWith('//')) {
        navigate(next, { replace: true });
      } else {
        navigate(data.user.role === 'viewer' ? '/' : '/dashboard', { replace: true });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page container">
      <div className="auth-card">
        <div className="auth-head">
          <span className="auth-icon"><Icon name="user" size={22} /></span>
          <h1>Welcome back to LiveX</h1>
          <p className="muted">Log in to manage your broadcasts, join private streams and chat with hosts.</p>
        </div>
        {next && (
          <div className="banner info">
            <Icon name="lock" size={16} />
            <span>Sign in to continue to the requested page.</span>
          </div>
        )}
        {error && (
          <div className="banner error" role="alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        )}
        <form className="form" onSubmit={submit} noValidate>
          <label className="field">
            <span>E-mail address</span>
            <input
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>Password</span>
            <div className="input-with-btn">
              <input
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="Your password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
              <button
                type="button"
                className="icon-btn ghost"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                <Icon name={showPassword ? 'eyeOff' : 'eye'} size={17} />
              </button>
            </div>
          </label>
          <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
            {submitting ? <span className="spinner" /> : <Icon name="arrowRight" size={17} />}
            {submitting ? 'Signing in…' : 'Log in'}
          </button>
        </form>
        <p className="auth-foot muted">
          New to LiveX? <Link to={`/register${next ? `?next=${encodeURIComponent(next)}` : ''}`}>Create a free account</Link>
        </p>
      </div>
      <div className="auth-aside">
        <h2>Your streams, chat and audience in one place.</h2>
        <ul className="check-list">
          <li><Icon name="check" size={16} /> Host dashboard with live viewer counts</li>
          <li><Icon name="check" size={16} /> Real analytics: peak, unique viewers and watch time</li>
          <li><Icon name="check" size={16} /> Public and private streams with secure access keys</li>
        </ul>
      </div>
    </div>
  );
}
