import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ChatMessage } from '../lib/types';
import { formatClock, initials, avatarColor } from '../lib/format';
import { Icon } from './Icons';

export interface ChatSelf {
  clientId: string;
  userId: string | null;
  name: string;
}

interface ChatProps {
  messages: ChatMessage[];
  chatEnabled: boolean;
  canModerate: boolean;
  self: ChatSelf;
  selfRole: string;
  blocked: boolean;
  connected: boolean;
  isLive: boolean;
  onSend: (text: string) => void;
  onDelete: (id: string) => void;
  onBlock: (target: { targetType: 'client' | 'user'; targetId: string; name: string }) => void;
  onRename: (name: string) => void;
}

export function Chat({
  messages,
  chatEnabled,
  canModerate,
  self,
  selfRole,
  blocked,
  connected,
  isLive,
  onSend,
  onDelete,
  onBlock,
  onRename,
}: ChatProps) {
  const [text, setText] = useState('');
  const [nameDraft, setNameDraft] = useState(self.name);
  const [editingName, setEditingName] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setNameDraft(self.name);
  }, [self.name]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, chatEnabled]);

  const visible = useMemo(() => messages.slice(-200), [messages]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const clean = text.trim();
    if (!clean) return;
    if (!connected) return;
    onSend(clean.slice(0, 500));
    setText('');
  };

  const applyName = (event: FormEvent) => {
    event.preventDefault();
    const clean = nameDraft.trim().slice(0, 30);
    if (clean.length >= 2) onRename(clean);
    setEditingName(false);
  };

  const isOwn = (message: ChatMessage) =>
    (self.userId && message.userId === self.userId) ||
    (!message.userId && message.userId === null && message.name === self.name);

  const inputDisabled = !chatEnabled || blocked || !connected;

  return (
    <div className="chat-panel">
      <div className="chat-head">
        <div className="chat-head-title">
          <Icon name="chat" size={18} />
          <h3>Live chat</h3>
          {chatEnabled ? (
            <span className={`badge ${connected ? 'badge-soft' : 'badge-offline'}`}>
              {connected ? 'Connected' : 'Offline'}
            </span>
          ) : (
            <span className="badge badge-offline">Disabled</span>
          )}
        </div>
        {!self.userId && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingName((v) => !v)}>
            <Icon name="name" size={14} /> {self.name}
          </button>
        )}
      </div>

      {editingName && !self.userId && (
        <form className="chat-rename" onSubmit={applyName}>
          <input
            className="input"
            value={nameDraft}
            maxLength={30}
            onChange={(event) => setNameDraft(event.target.value)}
            placeholder="Choose a chat name"
            aria-label="Chat display name"
          />
          <button type="submit" className="btn btn-primary btn-sm">
            Save
          </button>
        </form>
      )}

      <div className="chat-list" ref={listRef} aria-live="polite">
        {visible.length === 0 && (
          <div className="chat-empty">
            <Icon name="chat" size={22} />
            <p className="muted">
              {isLive ? 'No messages yet — say hello to the room.' : 'Chat opens when viewers join.'}
            </p>
          </div>
        )}
        {visible.map((message) => {
          if (message.deleted) {
            return (
              <div key={message.id} className="chat-msg deleted">
                <em>Message removed{message.deletedBy ? ` by ${message.deletedBy}` : ''}</em>
              </div>
            );
          }
          const moderator = message.role === 'host' || message.role === 'admin';
          const own = isOwn(message);
          const canBlock = canModerate && !moderator && !own;
          return (
            <div key={message.id} className={`chat-msg${own ? ' own' : ''}`}>
              <span className="avatar avatar-xs" style={{ background: avatarColor(message.userId || message.name) }}>
                {initials(message.name)}
              </span>
              <div className="chat-msg-body">
                <div className="chat-msg-meta">
                  <strong>{message.name}</strong>
                  {moderator && (
                    <span className="badge badge-host">
                      <Icon name="shield" size={10} /> {message.role === 'admin' ? 'Admin' : 'Host'}
                    </span>
                  )}
                  <span className="chat-msg-time">{formatClock(message.createdAt)}</span>
                  {canModerate && (
                    <span className="chat-msg-actions">
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm"
                        title="Remove message"
                        aria-label="Remove message"
                        onClick={() => onDelete(message.id)}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                      {canBlock && (
                        <button
                          type="button"
                          className="icon-btn icon-btn-sm"
                          title={`Block ${message.name} from chat`}
                          aria-label={`Block ${message.name}`}
                          onClick={() =>
                            onBlock({
                              targetType: message.userId ? 'user' : 'client',
                              targetId: message.userId || message.clientId || '',
                              name: message.name,
                            })
                          }
                        >
                          <Icon name="ban" size={13} />
                        </button>
                      )}
                    </span>
                  )}
                </div>
                <p className="chat-msg-text">{message.text}</p>
              </div>
            </div>
          );
        })}
      </div>

      {!chatEnabled && (
        <div className="chat-notice">
          <Icon name="info" size={16} /> The host has turned off chat for this stream.
        </div>
      )}
      {blocked && (
        <div className="chat-notice error">
          <Icon name="ban" size={16} /> You have been blocked from chatting on this stream.
        </div>
      )}

      <form className="chat-form" onSubmit={submit}>
        <input
          className="input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={inputDisabled ? 'Chat unavailable' : `Message as ${self.name}`}
          maxLength={500}
          disabled={inputDisabled}
          aria-label="Chat message"
        />
        <button type="submit" className="btn btn-primary" disabled={inputDisabled || !text.trim()}>
          <Icon name="arrowRight" size={16} />
        </button>
      </form>
      {selfRole === 'host' && <div className="chat-hint muted small">Host moderation tools active — hover a message to remove or block.</div>}
    </div>
  );
}
