import React, { useState, useEffect } from 'react';
import { ArrowDown, ArrowRight, Send, Download, FileText } from 'lucide-react';
import { GithubIcon } from '../components/BrandIcons';
import { CircuitBackground } from '../components/CircuitBackground';
import { ShareButton } from '../components/ShareButton';
import { useReveal } from '../hooks/useReveal';
import type { ProfileData, SocialLink } from '../services/contentLoader';
import './HeroSection.css';

const DYNAMIC_ROLES = [
  'ECE Student & Web Developer',
  'Digital Hardware & VLSI Learner',
  'Full-Stack TypeScript & React Developer',
  'Bridging Circuits, Logic & Code',
];

interface HeroSectionProps {
  profile: ProfileData;
  socialLinks: SocialLink[];
}

export const HeroSection: React.FC<HeroSectionProps> = ({ profile, socialLinks }) => {
  const { ref: contentRef, isVisible } = useReveal<HTMLDivElement>({ threshold: 0.05 });
  const [roleIndex, setRoleIndex] = useState(0);
  const [roleFading, setRoleFading] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => {
      setRoleFading(true);
      setTimeout(() => {
        setRoleIndex((prev) => (prev + 1) % DYNAMIC_ROLES.length);
        setRoleFading(false);
      }, 240);
    }, 3400);

    return () => clearInterval(timer);
  }, []);

  const github = socialLinks.find(l => l.id === 'github' && l.visible && l.showInHero);
  const linkedin = socialLinks.find(l => l.id === 'linkedin' && l.visible && l.showInHero);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 80, behavior: 'smooth' });
    }
  };

  return (
    <section id="hero" className="hero-section" aria-label="Introduction">
      <CircuitBackground />

      <div className="container hero-container" ref={contentRef}>
        <div className={`hero-content ${isVisible ? 'revealed' : ''}`}>
          {profile.availability?.show && (
            <div className="hero-availability" role="status">
              <span className="hero-availability-dot" aria-hidden="true" />
              <span>{profile.availability.status}</span>
            </div>
          )}

          <div className="hero-eyebrow">
            <span className="hero-eyebrow-rule" aria-hidden="true" />
            <span className="hero-eyebrow-text">{profile.tagline}</span>
          </div>

          <h1 className="hero-name">{profile.name}</h1>

          <div className="hero-headline-wrap">
            <h2 className="hero-headline">{profile.headline}</h2>
            <div className="hero-dynamic-role" aria-live="polite">
              <span className="hero-role-prefix" aria-hidden="true">&gt;</span>
              <span className={`hero-role-text ${roleFading ? 'fading' : ''}`}>
                {DYNAMIC_ROLES[roleIndex]}
              </span>
            </div>
          </div>

          <p className="hero-sub">{profile.subHeadline}</p>

          <div className="hero-actions" role="group" aria-label="Primary actions">
            <a
              href={profile.ctaPrimary.href}
              id="hero-explore-btn"
              className="hero-cta-btn hero-btn-primary"
              onClick={e => {
                e.preventDefault();
                scrollToSection(profile.ctaPrimary.href.replace('#', ''));
              }}
            >
              <span>{profile.ctaPrimary.label}</span>
              <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
            </a>

            <a
              href="/resume"
              id="hero-view-resume-btn"
              className="hero-cta-btn hero-btn-secondary"
              onClick={e => {
                e.preventDefault();
                window.history.pushState({}, '', '/resume');
                window.dispatchEvent(new PopStateEvent('popstate'));
              }}
              title="View Interactive HTML Resume"
            >
              <FileText size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>View Resume</span>
            </a>

            {profile.resumeUrl && (
              <a
                href={profile.resumeUrl}
                download="Sridhar_Vpr_Resume.pdf"
                id="hero-resume-btn"
                className="hero-cta-btn hero-btn-secondary"
                title="Download Sridhar VPR Resume (PDF)"
                aria-label="Download Resume PDF"
              >
                <Download size={16} strokeWidth={1.5} aria-hidden="true" />
                <span>Download Resume</span>
              </a>
            )}

            <a
              href="#contact"
              id="hero-contact-btn"
              className="hero-cta-btn hero-btn-secondary"
              onClick={e => {
                e.preventDefault();
                scrollToSection('contact');
              }}
            >
              <Send size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>Contact Me</span>
            </a>

            <ShareButton variant="hero" />
          </div>

          <div className="hero-social-links" role="list">
            {github && (
              <a
                href={github.url}
                target="_blank"
                rel="noopener noreferrer"
                className="hero-social-link"
                aria-label={`${github.label} profile`}
                role="listitem"
              >
                <GithubIcon size={16} />
                <span>{github.label}</span>
              </a>
            )}
            {linkedin && (
              <a
                href={linkedin.url}
                target="_blank"
                rel="noopener noreferrer"
                className="hero-social-link"
                aria-label={`${linkedin.label} profile`}
                role="listitem"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
                </svg>
                <span>{linkedin.label}</span>
              </a>
            )}
          </div>
        </div>

        {/* Right column: Framed architectural portrait + engineering spec strip */}
        <div className={`hero-visual ${isVisible ? 'revealed' : ''}`}>
          {profile.profileImage ? (
            <HeroPhoto src={profile.profileImage} name={profile.name} />
          ) : (
            <HeroVisualFallback />
          )}
        </div>
      </div>

      <button
        type="button"
        className="hero-scroll-hint"
        onClick={() => scrollToSection('about')}
        aria-label="Scroll to About section"
      >
        <ArrowDown size={16} strokeWidth={1.5} />
      </button>
    </section>
  );
};

const HeroPhoto: React.FC<{ src: string; name: string }> = ({ src, name }) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (imgFailed) {
    return <HeroVisualFallback />;
  }

  return (
    <div className="hero-photo-wrap">
      <div className="hero-photo-ring" aria-hidden="true" />
      <img
        src={src}
        alt={`${name} — profile photo`}
        className="hero-photo"
        loading="eager"
        onError={() => setImgFailed(true)}
      />
      <div className="hero-photo-decoration" aria-hidden="true">
        <svg viewBox="0 0 360 360" fill="none" width="100%" height="100%">
          <circle cx="180" cy="180" r="170" stroke="var(--accent-blue)" strokeWidth="0.5" strokeDasharray="6 4" opacity="0.3" />
          <circle cx="180" cy="180" r="145" stroke="var(--accent-violet)" strokeWidth="0.5" strokeDasharray="3 6" opacity="0.2" />
        </svg>
      </div>
    </div>
  );
};

const HeroVisualFallback: React.FC = () => (
  <div className="hero-portrait-card" aria-hidden="true">
    <div className="hero-visual-fallback">
      <span className="hero-fallback-title">Beyond the Circuit</span>
      <span className="hero-fallback-sub">Circuits · RTL · Full-Stack</span>
    </div>
  </div>
);
