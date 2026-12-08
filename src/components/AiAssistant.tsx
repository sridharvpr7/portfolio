import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Bot,
  X,
  Minus,
  Maximize2,
  Send,
  User,
  RotateCcw,
  Copy,
  Check,
  ExternalLink,
  AlertCircle,
  Compass,
} from 'lucide-react';
import { AiLauncher } from './ai/AiLauncher';
import { SuggestedQuestions } from './ai/SuggestedQuestions';
import {
  CHAT_HISTORY_STORAGE_KEY,
  QUICK_ACTIONS,
  getClientFallbackAnswer,
} from './ai/aiKnowledge';
import './AiAssistant.css';

export interface ChatMessageItem {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  isFallback?: boolean;
}

function formatTime(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function createWelcomeMessage(): ChatMessageItem {
  return {
    id: 'welcome',
    sender: 'assistant',
    text:
      "Ask about Sridhar's **ECE and VLSI** background, **full-stack projects**, **technical skills**, **certifications**, or **resume**.",
    timestamp: formatTime(),
  };
}

function loadSessionMessages(): ChatMessageItem[] {
  try {
    const raw = sessionStorage.getItem(CHAT_HISTORY_STORAGE_KEY);
    if (!raw) return [createWelcomeMessage()];
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      const valid = parsed.filter(
        (m): m is ChatMessageItem =>
          Boolean(m) &&
          typeof m.id === 'string' &&
          (m.sender === 'user' || m.sender === 'assistant') &&
          typeof m.text === 'string' &&
          typeof m.timestamp === 'string'
      );
      if (valid.length > 0) return valid;
    }
  } catch {
    // Ignore storage errors
  }
  return [createWelcomeMessage()];
}

function saveSessionMessages(msgs: ChatMessageItem[]): void {
  try {
    // Cap stored messages to last 40 to keep sessionStorage lightweight
    sessionStorage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify(msgs.slice(-40)));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Renders inline formatting: **bold**, `code`, and https:// links.
 */
function renderInlineTokens(text: string): React.ReactNode[] {
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|https?:\/\/[^\s)]+)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={`${match.index}-code`} className="ai-inline-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={`${match.index}-b`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('http://') || token.startsWith('https://')) {
      parts.push(
        <a
          key={`${match.index}-url`}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className="ai-inline-link"
        >
          {token}
        </a>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
}

export const AiAssistant: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [messages, setMessages] = useState<ChatMessageItem[]>(() => loadSessionMessages());
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [hasUnread, setHasUnread] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [showQuickActions, setShowQuickActions] = useState(false);
  const [apiNotice, setApiNotice] = useState<string | null>(null);
  const [lastFailedQuery, setLastFailedQuery] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const launcherBtnRef = useRef<HTMLButtonElement>(null);
  const inFlightRef = useRef(false);
  const msgCounterRef = useRef(0);

  const nextId = (prefix: string) => {
    msgCounterRef.current += 1;
    return `${prefix}_${Date.now()}_${msgCounterRef.current}`;
  };

  useEffect(() => {
    saveSessionMessages(messages);
  }, [messages]);

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  useEffect(() => {
    if (isOpen && !isMinimized) {
      scrollToBottom();
    }
  }, [messages, isLoading, isOpen, isMinimized, scrollToBottom]);

  // Focus input on open
  useEffect(() => {
    if (isOpen && !isMinimized) {
      const timer = setTimeout(() => textareaRef.current?.focus(), 60);
      return () => clearTimeout(timer);
    }
  }, [isOpen, isMinimized]);

  // Escape key closes the chat window and restores focus to launcher
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        setConfirmClear(false);
        setTimeout(() => launcherBtnRef.current?.focus(), 40);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 108)}px`;
  }, [inputValue]);

  const handleOpen = useCallback(() => {
    setIsOpen(true);
    setIsMinimized(false);
    setHasUnread(false);
  }, []);

  const handleClose = useCallback(() => {
    setIsOpen(false);
    setConfirmClear(false);
    setTimeout(() => launcherBtnRef.current?.focus(), 40);
  }, []);

  const handleToggleMinimize = useCallback(() => {
    setIsMinimized(prev => !prev);
  }, []);

  const handleCopy = useCallback((id: string, text: string) => {
    const cleanText = text.replace(/\[action:[^\]]+\]/g, '').trim();
    navigator.clipboard?.writeText(cleanText).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    }).catch(() => {});
  }, []);

  const handleSmartAction = useCallback((actionType: string, href?: string) => {
    if (actionType === 'github' || href?.startsWith('http')) {
      window.open(href || 'https://github.com/sridharvpr7', '_blank', 'noopener,noreferrer');
      return;
    }

    if (actionType === 'resume') {
      window.history.pushState({}, '', '/resume');
      window.dispatchEvent(new PopStateEvent('popstate'));
      setIsOpen(false);
      return;
    }

    if (actionType === 'download_resume') {
      const a = document.createElement('a');
      a.href = '/assets/resume/resume.pdf';
      a.download = 'Sridhar_Vpr_Resume.pdf';
      a.click();
      return;
    }

    const targetId = actionType.replace('#', '');
    const el = document.getElementById(targetId);
    if (el) {
      const top = el.getBoundingClientRect().top + window.scrollY - 80;
      window.scrollTo({ top, behavior: 'smooth' });
      if (window.innerWidth < 640) {
        setIsOpen(false);
      }
    }
  }, []);

  const sendMessage = useCallback(async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || inFlightRef.current) return;

    inFlightRef.current = true;
    setIsLoading(true);
    setApiNotice(null);
    setLastFailedQuery(null);
    setConfirmClear(false);

    const userMsg: ChatMessageItem = {
      id: nextId('usr'),
      sender: 'user',
      text: trimmed,
      timestamp: formatTime(),
    };

    const currentHistory = messages.slice(-6).map(m => ({
      role: m.sender === 'user' ? ('user' as const) : ('assistant' as const),
      content: m.text,
    }));

    setMessages(prev => [...prev, userMsg]);
    setInputValue('');

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: trimmed, history: currentHistory }),
        signal: AbortSignal.timeout(7000),
      });

      if (res.ok) {
        const data = (await res.json()) as { reply?: string };
        const assistantMsg: ChatMessageItem = {
          id: nextId('ai'),
          sender: 'assistant',
          text: data.reply || getClientFallbackAnswer(trimmed),
          timestamp: formatTime(),
        };
        setMessages(prev => [...prev, assistantMsg]);
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setLastFailedQuery(trimmed);
        if (res.status === 429) {
          setApiNotice(errData.error || 'Rate limit reached — answered using local portfolio data.');
        } else {
          setApiNotice('Live AI service unavailable — answered using local portfolio data.');
        }
        const fallbackMsg: ChatMessageItem = {
          id: nextId('ai'),
          sender: 'assistant',
          text: getClientFallbackAnswer(trimmed),
          timestamp: formatTime(),
          isFallback: true,
        };
        setMessages(prev => [...prev, fallbackMsg]);
      }
    } catch {
      setLastFailedQuery(trimmed);
      setApiNotice('Connection issue — answered using offline portfolio data.');
      const fallbackMsg: ChatMessageItem = {
        id: nextId('ai'),
        sender: 'assistant',
        text: getClientFallbackAnswer(trimmed),
        timestamp: formatTime(),
        isFallback: true,
      };
      setMessages(prev => [...prev, fallbackMsg]);
    } finally {
      inFlightRef.current = false;
      setIsLoading(false);
      if (isMinimized || !isOpen) {
        setHasUnread(true);
      }
    }
  }, [isMinimized, isOpen, messages]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(inputValue);
    }
  };

  const hasConversation = messages.some(m => m.sender === 'user');

  const handleRequestReset = () => {
    if (!hasConversation) {
      setMessages([createWelcomeMessage()]);
      setApiNotice(null);
      return;
    }
    setConfirmClear(true);
  };

  const handleConfirmReset = () => {
    setMessages([createWelcomeMessage()]);
    setConfirmClear(false);
    setApiNotice(null);
    textareaRef.current?.focus();
  };

  const renderMessageContent = (text: string) => {
    const actionRegex = /\[action:([^:]+):([^\]]+)\]/g;
    const actions: Array<{ type: string; label: string }> = [];
    let match: RegExpExecArray | null;

    while ((match = actionRegex.exec(text)) !== null) {
      actions.push({ type: match[1], label: match[2] });
    }

    const cleanText = text.replace(/\[action:[^\]]+\]/g, '').trim();
    const lines = cleanText.split('\n');

    return (
      <div className="ai-bubble-content-wrap">
        <div className="ai-bubble-text">
          {lines.map((line, i) => (
            <React.Fragment key={i}>
              {renderInlineTokens(line)}
              {i < lines.length - 1 && <br />}
            </React.Fragment>
          ))}
        </div>

        {actions.length > 0 && (
          <div className="ai-smart-actions-wrap">
            {actions.map((act, idx) => (
              <button
                key={`${act.type}-${idx}`}
                type="button"
                className="ai-smart-action-chip"
                onClick={() => handleSmartAction(act.type)}
              >
                <span>{act.label}</span>
                <ExternalLink size={11} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="ai-assistant-root">
      {/* Draggable Floating AI Companion Launcher */}
      {!isOpen && (
        <AiLauncher
          onOpen={handleOpen}
          hasUnread={hasUnread}
          isMinimized={isMinimized}
          buttonRef={launcherBtnRef}
        />
      )}

      {/* Floating Chat Window */}
      {isOpen && (
        <div className="ai-modal-dock">
          <div
            className={`ai-chat-card ${isMinimized ? 'minimized' : ''}`}
            role="dialog"
            aria-modal="false"
            aria-label="Beyond AI Portfolio Assistant"
          >
            {/* Header Bar */}
            <div className="ai-header">
              <div className="ai-header-info">
                <div className="ai-avatar" aria-hidden="true">
                  <Bot size={16} strokeWidth={1.5} />
                  <span className="ai-status-dot" />
                </div>
                <div className="ai-title-wrap">
                  <div className="ai-title-row">
                    <span className="ai-title">Beyond AI</span>
                    <span className="ai-online-meta">Online</span>
                  </div>
                  <span className="ai-subtitle">Portfolio Assistant</span>
                </div>
              </div>

              <div className="ai-header-actions">
                <button
                  type="button"
                  className={`ai-action-btn ${showQuickActions ? 'active' : ''}`}
                  onClick={() => setShowQuickActions(prev => !prev)}
                  title="Quick actions"
                  aria-label="Toggle quick actions"
                  aria-expanded={showQuickActions}
                >
                  <Compass size={16} strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  className="ai-action-btn"
                  onClick={handleRequestReset}
                  title="New conversation"
                  aria-label="Start new conversation"
                >
                  <RotateCcw size={16} strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  className="ai-action-btn"
                  onClick={handleToggleMinimize}
                  title={isMinimized ? 'Restore chat' : 'Minimize chat'}
                  aria-label={isMinimized ? 'Restore chat' : 'Minimize chat'}
                >
                  {isMinimized ? <Maximize2 size={16} strokeWidth={1.5} /> : <Minus size={16} strokeWidth={1.5} />}
                </button>
                <button
                  type="button"
                  className="ai-action-btn close"
                  onClick={handleClose}
                  title="Close chat (Esc)"
                  aria-label="Close chat"
                >
                  <X size={16} strokeWidth={1.5} />
                </button>
              </div>
            </div>

            {/* Clear Conversation Confirmation Banner */}
            {!isMinimized && confirmClear && (
              <div className="ai-confirm-bar" role="alert">
                <span>Start a new conversation?</span>
                <div className="ai-confirm-actions">
                  <button type="button" className="ai-confirm-yes" onClick={handleConfirmReset}>
                    Clear
                  </button>
                  <button type="button" className="ai-confirm-no" onClick={() => setConfirmClear(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Collapsible Quick Actions Drawer */}
            {!isMinimized && (showQuickActions || !hasConversation) && (
              <div className="ai-quick-actions-bar" aria-label="Quick navigation actions">
                {QUICK_ACTIONS.map(action => (
                  <button
                    key={action.id}
                    type="button"
                    className="ai-quick-action-pill"
                    onClick={() => handleSmartAction(action.actionType, action.href)}
                  >
                    <span>{action.label}</span>
                    <ExternalLink size={10} aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}

            {!isMinimized && (
              <>
                {/* Message History */}
                <div
                  className="ai-messages-container"
                  aria-live="polite"
                  aria-relevant="additions"
                >
                  {messages.map((msg) => (
                    <div key={msg.id} className={`ai-message-row ${msg.sender}`}>
                      <div className="ai-message-avatar" aria-hidden="true">
                        {msg.sender === 'assistant' ? <Bot size={14} /> : <User size={14} />}
                      </div>
                      <div className="ai-bubble">
                        {msg.sender === 'assistant' ? (
                          renderMessageContent(msg.text)
                        ) : (
                          <div className="ai-bubble-text">{msg.text}</div>
                        )}
                        <div className="ai-bubble-footer">
                          <span className="ai-bubble-time">{msg.timestamp}</span>
                          <button
                            type="button"
                            className="ai-copy-btn"
                            onClick={() => handleCopy(msg.id, msg.text)}
                            title="Copy message"
                            aria-label="Copy message"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check size={11} className="ai-copy-success" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={11} />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}

                  {isLoading && (
                    <div className="ai-message-row assistant" aria-label="Beyond AI is typing">
                      <div className="ai-message-avatar" aria-hidden="true">
                        <Bot size={14} />
                      </div>
                      <div className="ai-bubble typing">
                        <div className="ai-typing-indicator">
                          <span />
                          <span />
                          <span />
                        </div>
                      </div>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Friendly Notice / Retry Banner */}
                {apiNotice && (
                  <div className="ai-notice-banner" role="status">
                    <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
                    <span className="ai-notice-text">{apiNotice}</span>
                    {lastFailedQuery && !isLoading && (
                      <button
                        type="button"
                        className="ai-retry-btn"
                        onClick={() => sendMessage(lastFailedQuery)}
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}

                {/* Categorized Suggested Questions */}
                <SuggestedQuestions
                  onSelectQuestion={sendMessage}
                  disabled={isLoading}
                  defaultExpanded={!hasConversation}
                />

                {/* Chat Input Bar */}
                <div className="ai-input-bar">
                  <div className="ai-input-wrap">
                    <textarea
                      ref={textareaRef}
                      rows={1}
                      className="ai-input"
                      placeholder="Ask a question"
                      value={inputValue}
                      onChange={(e) => setInputValue(e.target.value)}
                      onKeyDown={handleKeyDown}
                      maxLength={500}
                      disabled={isLoading}
                      aria-label="Message Beyond AI"
                    />
                    {inputValue.length > 0 && !isLoading && (
                      <button
                        type="button"
                        className="ai-clear-input-btn"
                        onClick={() => {
                          setInputValue('');
                          textareaRef.current?.focus();
                        }}
                        title="Clear input"
                        aria-label="Clear message input"
                      >
                        <X size={14} strokeWidth={1.5} />
                      </button>
                    )}
                    {inputValue.length === 0 && !isLoading && (
                      <kbd className="ai-keycap" aria-hidden="true">Enter</kbd>
                    )}
                  </div>
                  <button
                    type="button"
                    className="ai-send-btn"
                    onClick={() => sendMessage(inputValue)}
                    disabled={!inputValue.trim() || isLoading}
                    aria-label="Send message"
                    title="Send"
                  >
                    <Send size={16} strokeWidth={1.5} />
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
