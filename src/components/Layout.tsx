import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { avatarColor, initials } from '../lib/format';
import { Brand, Icon } from './Icons';

export function PublicLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  const canHost = user?.role === 'host' || user?.role === 'admin';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="container topbar-inner">
          <Brand to="/" />
          <nav className={`main-nav${menuOpen ? ' open' : ''}`} aria-label="Primary navigation">
            <NavLink to="/" end className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
              Home
            </NavLink>
            <Link to="/#live" className="nav-link" onClick={() => setMenuOpen(false)}>
              Live now
            </Link>
            {canHost ? (
              <NavLink to="/dashboard" className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
                Host dashboard
              </NavLink>
            ) : (
              <Link to="/register?as=host" className="nav-link">
                Go live
              </Link>
            )}
          </nav>

          <div className="topbar-actions">
            {user ? (
              <>
                <Link to={canHost ? '/dashboard' : '/'} className="user-chip" title={user.email}>
                  <span className="avatar" style={{ background: avatarColor(user.id) }}>
                    {initials(user.displayName)}
                  </span>
                  <span className="user-chip-text">
                    <strong>{user.displayName}</strong>
                    <small>{user.role}</small>
                  </span>
                </Link>
                <button type="button" className="btn btn-ghost btn-sm" onClick={handleLogout}>
                  <Icon name="logout" size={16} />
                  <span className="hide-sm">Sign out</span>
                </button>
              </>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost btn-sm">
                  Log in
                </Link>
                <Link to="/register" className="btn btn-primary btn-sm">
                  Sign up free
                </Link>
              </>
            )}
            <button
              type="button"
              className="icon-btn menu-btn"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <Icon name={menuOpen ? 'close' : 'menu'} />
            </button>
          </div>
        </div>
      </header>

      <main className="page-main">
        <Outlet />
      </main>

      <footer className="site-footer">
        <div className="container footer-grid">
          <div>
            <Brand to="/" />
            <p className="muted footer-tagline">
              Live screen, camera and microphone broadcasting with low-latency WebRTC delivery, live chat and host analytics.
            </p>
          </div>
          <div>
            <h4>Platform</h4>
            <Link to="/#live">Live streams</Link>
            <Link to="/#features">Features</Link>
            <Link to="/#scale">Infrastructure</Link>
          </div>
          <div>
            <h4>Creators</h4>
            <Link to={canHost ? '/dashboard' : '/register?as=host'}>Start a broadcast</Link>
            <Link to="/register">Create an account</Link>
            <Link to="/login">Log in</Link>
          </div>
          <div>
            <h4>Good to know</h4>
            <p className="muted small">
              Public streams can be watched by anyone with the link. Private streams require an access key or an invitation from the host.
            </p>
          </div>
        </div>
        <div className="container footer-bottom">
          <span>© {new Date().getFullYear()} LiveX. All rights reserved.</span>
          <span className="muted">Built for low-latency live broadcasting.</span>
        </div>
      </footer>
    </div>
  );
}
