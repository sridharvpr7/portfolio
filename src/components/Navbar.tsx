import React, { useState, useEffect, useRef } from 'react';
import { Sun, Moon, Menu, X, ExternalLink, Globe } from 'lucide-react';
import { useLanguage } from '../hooks/useLanguage';
import type { NavItem, SocialLink } from '../services/contentLoader';
import './Navbar.css';

interface NavbarProps {
  items: NavItem[];
  socialLinks: SocialLink[];
  activeSection: string;
  resumeUrl: string;
  brandName?: string;
  isDark: boolean;
  onThemeToggle: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  items,
  socialLinks,
  activeSection,
  resumeUrl: _resumeUrl,
  brandName = 'Sridhar',
  isDark,
  onThemeToggle,
}) => {
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileToggleRef = useRef<HTMLButtonElement>(null);
  const { language, toggleLanguage, t } = useLanguage();

  const sorted = [...items].sort((a, b) => a.order - b.order);
  const githubLink = socialLinks.find(l => l.id === 'github' && l.visible);

  const getNavLabel = (item: NavItem) => {
    const key = `nav_${item.id}` as Parameters<typeof t>[0];
    const translated = t(key);
    if (!translated || translated === key || translated.startsWith('nav_')) {
      return item.label || item.id.charAt(0).toUpperCase() + item.id.slice(1);
    }
    return translated;
  };

  useEffect(() => {
    const handler = () => setScrolled(window.scrollY > 20);
    window.addEventListener('scroll', handler, { passive: true });
    return () => window.removeEventListener('scroll', handler);
  }, []);

  useEffect(() => {
    if (mobileOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => { document.body.style.overflow = ''; };
  }, [mobileOpen]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        setTimeout(() => mobileToggleRef.current?.focus(), 40);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const handleNavClick = (href: string) => {
    setMobileOpen(false);
    const id = href.replace('#', '');
    const el = document.getElementById(id);
    if (el) {
      const top = el.getBoundingClientRect().top + window.scrollY - 80;
      window.scrollTo({ top, behavior: 'smooth' });
    }
  };

  return (
    <>
      <header className={`navbar ${scrolled ? 'scrolled' : ''}`} role="banner">
        <div className="navbar-inner">
          <a
            href="#hero"
            className="navbar-logo"
            onClick={e => { e.preventDefault(); handleNavClick('#hero'); }}
            aria-label="Go to top"
          >
            <span className="navbar-logo-mark">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M3 12h4l2-7 4 14 2-7h6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </span>
            <span className="navbar-logo-text">{brandName}</span>
          </a>

          <nav className="navbar-links" role="navigation" aria-label="Main navigation">
            {sorted.map(item => (
              <a
                key={item.id}
                href={item.href}
                className={`navbar-link ${activeSection === item.id ? 'active' : ''}`}
                onClick={e => { e.preventDefault(); handleNavClick(item.href); }}
                aria-current={activeSection === item.id ? 'page' : undefined}
              >
                {getNavLabel(item)}
              </a>
            ))}
          </nav>

          <div className="navbar-actions">
            {/* Language Switcher */}
            <button
              id="language-toggle"
              type="button"
              className="navbar-icon-btn navbar-lang-btn"
              onClick={toggleLanguage}
              aria-label={language === 'en' ? 'Switch to Tamil language' : 'Switch to English language'}
              title={language === 'en' ? 'தமிழில் காண்க' : 'Switch to English'}
            >
              <Globe size={15} />
              <span className="navbar-lang-badge">{language === 'en' ? 'தமிழ்' : 'EN'}</span>
            </button>

            <button
              id="theme-toggle"
              className="navbar-icon-btn"
              onClick={onThemeToggle}
              aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              title={isDark ? 'Light mode' : 'Dark mode'}
            >
              {isDark ? <Sun size={17} /> : <Moon size={17} />}
            </button>

            {githubLink && (
              <a
                href={githubLink.url}
                target="_blank"
                rel="noopener noreferrer"
                className="navbar-icon-btn"
                aria-label="GitHub profile"
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"/>
                </svg>
              </a>
            )}

            <a
              href="/resume"
              onClick={e => {
                e.preventDefault();
                window.history.pushState({}, '', '/resume');
                window.dispatchEvent(new PopStateEvent('popstate'));
              }}
              className="btn btn-primary btn-sm navbar-resume-btn"
              id="nav-resume-btn"
            >
              {t('hero_resume')} <ExternalLink size={13} />
            </a>

            <button
              ref={mobileToggleRef}
              type="button"
              className="navbar-icon-btn navbar-mobile-toggle"
              onClick={() => setMobileOpen(o => !o)}
              aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={mobileOpen}
              aria-controls="mobile-nav"
            >
              {mobileOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile drawer */}
      <div
        id="mobile-nav"
        className={`mobile-nav ${mobileOpen ? 'open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Mobile navigation"
      >
        <div className="mobile-nav-inner">
          <nav className="mobile-nav-links">
            {sorted.map((item, i) => (
              <a
                key={item.id}
                href={item.href}
                className={`mobile-nav-link ${activeSection === item.id ? 'active' : ''}`}
                style={{ animationDelay: `${i * 0.05}s` }}
                onClick={e => { e.preventDefault(); handleNavClick(item.href); }}
              >
                <span className="font-mono" style={{ fontSize: '0.7rem', color: 'var(--accent-blue)', marginRight: '0.5rem' }}>
                  0{i + 1}.
                </span>
                {getNavLabel(item)}
              </a>
            ))}
          </nav>

          <div className="mobile-nav-actions">
            {/* Mobile Language Switcher */}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={toggleLanguage}
              style={{ width: '100%', justifyContent: 'center', gap: '0.5rem' }}
            >
              <Globe size={15} />
              <span>{language === 'en' ? 'தமிழில் காண்க (Tamil)' : 'Switch to English'}</span>
            </button>

            <a
              href="/resume"
              onClick={e => {
                e.preventDefault();
                setMobileOpen(false);
                window.history.pushState({}, '', '/resume');
                window.dispatchEvent(new PopStateEvent('popstate'));
              }}
              className="btn btn-primary"
              style={{ width: '100%', justifyContent: 'center' }}
            >
              {t('hero_resume')} <ExternalLink size={14} />
            </a>
            <button
              className="btn btn-secondary"
              onClick={onThemeToggle}
              style={{ width: '100%', justifyContent: 'center' }}
            >
              {isDark ? <><Sun size={15} /> Light Mode</> : <><Moon size={15} /> Dark Mode</>}
            </button>
          </div>
        </div>
      </div>

      {mobileOpen && (
        <div className="mobile-nav-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />
      )}
    </>
  );
};
