import { useEffect, useState } from 'react';
import { subscribeToasts, type ToastItem } from '../lib/toast';
import { Icon } from './Icons';

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    const timers = new Map<number, ReturnType<typeof setTimeout>>();
    const unsubscribe = subscribeToasts((item) => {
      setItems((prev) => [...prev.slice(-3), item]);
      timers.set(
        item.id,
        setTimeout(() => {
          setItems((prev) => prev.filter((t) => t.id !== item.id));
          timers.delete(item.id);
        }, 4200),
      );
    });
    return () => {
      unsubscribe();
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, []);

  if (items.length === 0) return null;
  return (
    <div className="toaster" role="status" aria-live="polite">
      {items.map((item) => (
        <div key={item.id} className={`toast toast-${item.kind}`}>
          <Icon name={item.kind === 'success' ? 'check' : item.kind === 'error' ? 'alert' : 'info'} size={16} />
          <span>{item.message}</span>
          <button
            type="button"
            className="toast-close"
            aria-label="Dismiss notification"
            onClick={() => setItems((prev) => prev.filter((t) => t.id !== item.id))}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
