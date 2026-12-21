import { Navigate, Route, Routes } from 'react-router-dom';
import { PublicLayout } from './components/Layout';
import { Home } from './pages/Home';
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { NotFound } from './pages/NotFound';
import { Watch } from './pages/Watch';
import { Dashboard } from './pages/Dashboard';
import { Studio } from './pages/Studio';
import { Admin } from './pages/Admin';

export function App() {
  return (
    <Routes>
      <Route element={<PublicLayout />}>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/watch/:slug" element={<Watch />} />
        <Route path="*" element={<NotFound />} />
      </Route>
      <Route path="/dashboard" element={<Dashboard />} />
      <Route path="/dashboard/streams/:id" element={<Studio />} />
      <Route path="/admin" element={<Admin />} />
      <Route path="/admin/*" element={<Navigate to="/admin" replace />} />
    </Routes>
  );
}
