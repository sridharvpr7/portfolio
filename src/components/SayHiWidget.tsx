import React, { useState, useEffect, useRef } from 'react';
import { X, CheckCircle, Trash2 } from 'lucide-react';
import {
  fetchSayHiStatus,
  submitSayHiName,
  deleteSayHiName,
} from '../services/analyticsService';
import './SayHiWidget.css';

const ANON_DISMISSED_KEY = 'pf_sayhi_anon';
const SUBMITTED_NAME_KEY = 'pf_sayhi_name';

export const SayHiWidget: React.FC = () => {
  const [enabled, setEnabled] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [dismissedAnon, setDismissedAnon] = useState(() => {
    try {
      return sessionStorage.getItem(ANON_DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [savedName, setSavedName] = useState(() => {
    try {
      return localStorage.getItem(SUBMITTED_NAME_KEY) || '';
    } catch {
      return '';
    }
  });
  const [nameInput, setNameInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const fabRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        setTimeout(() => fabRef.current?.focus(), 20);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  useEffect(() => {
    let cancelled = false;
    fetchSayHiStatus().then((status) => {
      if (!cancelled) {
        setEnabled(status.enabled);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!enabled || dismissedAnon) {
    return null;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setErrorMsg('Please enter your name, or choose Continue Anonymously.');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    const res = await submitSayHiName(trimmed);
    setSubmitting(false);

    if (!res.ok) {
      setErrorMsg(res.error || 'Could not submit right now.');
      return;
    }

    try {
      localStorage.setItem(SUBMITTED_NAME_KEY, trimmed);
    } catch {
      // ignore storage errors
    }
    setSavedName(trimmed);
    setConfirmation(res.message || `Thanks for saying hi, ${trimmed}!`);
    setNameInput('');
  };

  const handleContinueAnonymously = () => {
    try {
      sessionStorage.setItem(ANON_DISMISSED_KEY, '1');
    } catch {
      // ignore
    }
    setDismissedAnon(true);
    setIsOpen(false);
  };

  const handleDeleteName = async () => {
    setSubmitting(true);
    const res = await deleteSayHiName();
    setSubmitting(false);
    if (res.ok) {
      try {
        localStorage.removeItem(SUBMITTED_NAME_KEY);
      } catch {
        // ignore
      }
      setSavedName('');
      setConfirmation('');
      setIsOpen(false);
    }
  };

  return (
    <div className="sayhi-root">
      {isOpen && (
        <div
          className="sayhi-card"
          role="dialog"
          aria-modal="false"
          aria-labelledby="sayhi-title"
        >
          <div className="sayhi-header">
            <h3 id="sayhi-title" className="sayhi-title">
              Say Hi 👋
            </h3>
            <button
              type="button"
              className="sayhi-close"
              onClick={() => setIsOpen(false)}
              aria-label="Close Say Hi dialog"
            >
              <X size={16} />
            </button>
          </div>

          {confirmation || savedName ? (
            <div className="sayhi-confirmed">
              <div className="sayhi-confirmed-msg">
                <CheckCircle size={18} />
                <span>{confirmation || `Nice to see you again, ${savedName}!`}</span>
              </div>
              <p className="sayhi-privacy-note">
                Your name is stored only with your anonymous visit ID. You can remove it anytime.
              </p>
              <div className="sayhi-actions">
                <button
                  type="button"
                  className="sayhi-btn sayhi-btn-ghost"
                  onClick={handleDeleteName}
                  disabled={submitting}
                >
                  <Trash2 size={14} />
                  Remove My Name
                </button>
                <button
                  type="button"
                  className="sayhi-btn sayhi-btn-primary"
                  onClick={() => setIsOpen(false)}
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="sayhi-form" noValidate>
              <p className="sayhi-privacy-note">
                Optional — share just your first name or nickname so I know who stopped by. No email, phone, or login required, and you can delete it anytime.
              </p>

              <label htmlFor="sayhi-name-input" className="sayhi-label">
                Your Name
              </label>
              <input
                id="sayhi-name-input"
                type="text"
                maxLength={50}
                value={nameInput}
                onChange={(e) => {
                  setNameInput(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="e.g. Alex"
                className="sayhi-input"
                disabled={submitting}
                autoComplete="given-name"
              />

              {errorMsg && (
                <p className="sayhi-error" role="alert">
                  {errorMsg}
                </p>
              )}

              <div className="sayhi-actions">
                <button
                  type="submit"
                  className="sayhi-btn sayhi-btn-primary"
                  disabled={submitting}
                >
                  {submitting ? 'Sending...' : 'Say Hi 👋'}
                </button>
                <button
                  type="button"
                  className="sayhi-btn sayhi-btn-secondary"
                  onClick={() => setIsOpen(false)}
                  disabled={submitting}
                >
                  Maybe Later
                </button>
                <button
                  type="button"
                  className="sayhi-btn sayhi-btn-ghost"
                  onClick={handleContinueAnonymously}
                  disabled={submitting}
                >
                  Continue Anonymously
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      <button
        ref={fabRef}
        type="button"
        className="sayhi-fab"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-label="Say Hi"
      >
        <span>Say Hi</span>
        <span aria-hidden="true">👋</span>
      </button>
    </div>
  );
};
