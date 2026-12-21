import { Link } from 'react-router-dom';
import { Icon } from '../components/Icons';

export function NotFound() {
  return (
    <div className="notfound container">
      <span className="notfound-code">404</span>
      <h1>This page is off the air</h1>
      <p className="muted">The page you were looking for does not exist, or the stream was removed.</p>
      <Link to="/" className="btn btn-primary">
        <Icon name="arrowRight" size={16} /> Back to LiveX home
      </Link>
    </div>
  );
}
