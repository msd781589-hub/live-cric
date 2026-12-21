import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Icon } from '../components/Icons';
import type { User } from '../lib/types';

export function Register() {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next') || '';
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [accountType, setAccountType] = useState<'viewer' | 'host'>(params.get('as') === 'host' ? 'host' : 'viewer');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (displayName.trim().length < 2) {
      setError('Display name must be at least 2 characters.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter a valid e-mail address.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    setSubmitting(true);
    try {
      const data = await api<{ user: User }>('/api/auth/register', {
        method: 'POST',
        body: { displayName: displayName.trim(), email: email.trim(), password, accountType },
      });
      setUser(data.user);
      if (next && next.startsWith('/') && !next.startsWith('//')) {
        navigate(next, { replace: true });
      } else if (data.user.role === 'host' || data.user.role === 'admin') {
        navigate('/dashboard', { replace: true });
      } else {
        navigate('/', { replace: true });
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
          <span className="auth-icon"><Icon name="spark" size={22} /></span>
          <h1>Create your LiveX account</h1>
          <p className="muted">Free to join. Watch streams, chat, or start broadcasting your own in minutes.</p>
        </div>
        {error && (
          <div className="banner error" role="alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        )}
        <form className="form" onSubmit={submit} noValidate>
          <div className="type-picker" role="radiogroup" aria-label="Account type">
            <button
              type="button"
              role="radio"
              aria-checked={accountType === 'viewer'}
              className={`type-option${accountType === 'viewer' ? ' active' : ''}`}
              onClick={() => setAccountType('viewer')}
            >
              <Icon name="eye" size={20} />
              <strong>Viewer</strong>
              <span>Watch, chat and follow creators</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={accountType === 'host'}
              className={`type-option${accountType === 'host' ? ' active' : ''}`}
              onClick={() => setAccountType('host')}
            >
              <Icon name="broadcast" size={20} />
              <strong>Host</strong>
              <span>Broadcast screen, camera and mic</span>
            </button>
          </div>
          <label className="field">
            <span>Display name</span>
            <input
              type="text"
              autoComplete="nickname"
              placeholder="How viewers will see you"
              value={displayName}
              maxLength={40}
              onChange={(event) => setDisplayName(event.target.value)}
              required
            />
          </label>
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
                autoComplete="new-password"
                placeholder="At least 8 characters"
                value={password}
                minLength={8}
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
            <small className="hint">Minimum 8 characters. Passwords are stored using scrypt hashing.</small>
          </label>
          <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
            {submitting ? <span className="spinner" /> : <Icon name="arrowRight" size={17} />}
            {submitting ? 'Creating account…' : accountType === 'host' ? 'Create host account' : 'Create viewer account'}
          </button>
        </form>
        <p className="auth-foot muted">
          Already have an account? <Link to={`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`}>Log in</Link>
        </p>
      </div>
      <div className="auth-aside">
        <h2>Start broadcasting with everything included.</h2>
        <ul className="check-list">
          <li><Icon name="check" size={16} /> Screen, tab and window sharing plus camera overlay</li>
          <li><Icon name="check" size={16} /> Microphone with echo cancellation and system audio</li>
          <li><Icon name="check" size={16} /> Unique viewer link for every stream</li>
          <li><Icon name="check" size={16} /> Public or private rooms with access keys and invitations</li>
        </ul>
      </div>
    </div>
  );
}
