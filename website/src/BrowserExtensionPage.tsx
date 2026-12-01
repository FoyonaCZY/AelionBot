import { useEffect, useRef, useState } from 'react';
import { Aurora } from './Aurora';
import { browserExtensionCopy } from './browser-extension-content';
import { browserExtensionHref } from './download-platform.mjs';
import { homeCopy } from './home-content';
import { Icon } from './Icon';
import { Mark } from './Mark';
import { readSiteLanguage, rememberSiteLanguage } from './locale.mjs';
import { version } from '../../package.json';
import { siteCopy, siteLanguages, type SiteLanguage } from './site-i18n';
import { useHeaderMenu } from './useHeaderMenu';
import { useMotionPreference, useSiteMotion } from './useSiteMotion';
import site from '../site.json';

/** A line of copy with `code` and **button names** marked up. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(`[^`]+`|\*\*[^*]+\*\*)/)
        .map((part, index) =>
          part.startsWith('`') ? (
            <code key={index}>{part.slice(1, -1)}</code>
          ) : part.startsWith('**') ? (
            <strong key={index}>{part.slice(2, -2)}</strong>
          ) : (
            part
          ),
        )}
    </>
  );
}

/** /browser-extension/: download and install guide for the AelionBot browser extension. */
export default function BrowserExtensionPage() {
  const root = useRef<HTMLDivElement>(null);
  const motion = useMotionPreference();
  useSiteMotion(root, motion.enabled);
  const [language, setLanguage] = useState<SiteLanguage>(() => readSiteLanguage() as SiteLanguage);
  const { open: menuOpen, setOpen: setMenuOpen, button: menuButton } = useHeaderMenu();
  const copy = browserExtensionCopy[language],
    shared = siteCopy[language],
    home = homeCopy[language];
  const zip = browserExtensionHref(site.repository),
    homeHref = `/?lang=${language}`;
  const sectionLinks = [
    { href: '#install', label: copy.nav.install },
    { href: '#safety', label: copy.nav.safety },
    { href: '#help', label: copy.nav.help },
  ];

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = copy.title;
    document.querySelector('meta[name="description"]')?.setAttribute('content', copy.description);
    document.querySelector('meta[property="og:title"]')?.setAttribute('content', copy.title);
    document.querySelector('meta[property="og:description"]')?.setAttribute('content', copy.description);
    rememberSiteLanguage(language);
  }, [language, copy]);

  return (
    <div ref={root} id="top" className="home ext-page" data-motion={motion.enabled ? 'on' : 'off'}>
      <a className="skip-link" href="#main">
        {shared.skip}
      </a>
      <header className="site-header">
        <div className="header-shell">
          <a className="brand" href={homeHref} aria-label={shared.home}>
            <Mark className="brand-mark" />
            <span>AelionBot</span>
          </a>
          <nav id="main-navigation" className={`main-nav ${menuOpen ? 'is-open' : ''}`} aria-label={shared.mainNav}>
            {sectionLinks.map((link) => (
              <a key={link.href} href={link.href} onClick={() => setMenuOpen(false)}>
                {link.label}
              </a>
            ))}
            <a href={`/blog/?lang=${language}`} onClick={() => setMenuOpen(false)}>
              {shared.blog}
            </a>
            <a href={site.repository} target="_blank" rel="noopener noreferrer" onClick={() => setMenuOpen(false)}>
              {shared.github}
            </a>
          </nav>
          <div className="header-actions">
            <select
              className="language-switcher"
              aria-label={language === 'en' ? 'Language' : language === 'zh-TW' ? '語言' : '语言'}
              value={language}
              onChange={(event) => setLanguage(event.target.value as SiteLanguage)}
            >
              {siteLanguages.map((option) => (
                <option value={option.value} key={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <a className="pill pill-glass header-download" href={zip}>
              {copy.download}
            </a>
            <button
              ref={menuButton}
              className="menu-button"
              aria-label={menuOpen ? shared.closeNav : shared.openNav}
              aria-controls="main-navigation"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <Icon name={menuOpen ? 'close' : 'menu'} />
            </button>
          </div>
        </div>
      </header>

      <main id="main">
        <section className="hero" aria-labelledby="extension-title">
          <div className="hero-card ext-hero-card">
            <Aurora scene="veils" />
            <div className="ext-hero-inner shell-narrow">
              <p className="kicker">{copy.kicker}</p>
              <h1 id="extension-title" className="display">
                {copy.heading}
              </h1>
              <p className="serif-lead">{copy.lead}</p>
              <div className="download-card ext-download">
                <div className="download-panel">
                  <a className="pill pill-light pill-large" href={zip}>
                    <Icon name="down" size={18} />
                    {copy.download}
                  </a>
                  <p className="download-meta">{copy.downloadFile}</p>
                </div>
                <ul className="ext-requirements">
                  {copy.requirements.map((item) => (
                    <li key={item}>
                      <Icon name="check" size={14} />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
              <a className="text-link" href={`${homeHref}#download`}>
                {copy.getApp}
              </a>
            </div>
          </div>
        </section>

        <dl className="ext-points shell">
          {copy.points.map((point, index) => (
            <div key={point.title} data-reveal data-delay={index + 1}>
              <dt>{point.title}</dt>
              <dd>{point.text}</dd>
            </div>
          ))}
        </dl>

        <section className="ext-section shell" id="install" aria-labelledby="install-title">
          <div className="section-head" data-reveal>
            <p className="kicker">{copy.installKicker}</p>
            <h2 id="install-title" className="display">
              {copy.installTitle}
            </h2>
            <p className="serif-lead">{copy.installLead}</p>
          </div>
          <div className="ext-guide">
            <ol className="ext-steps">
              {copy.steps.map((step, index) => (
                <li key={step.title} data-reveal>
                  <span>{String(index + 1).padStart(2, '0')}</span>
                  <div>
                    <h3>{step.title}</h3>
                    <p>
                      <Rich text={step.text} />
                    </p>
                    {index === 0 && (
                      <a className="pill pill-glass ext-step-download" href={zip}>
                        <Icon name="down" size={16} />
                        {copy.download}
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            <div className="ext-panel" id="update" data-reveal>
              <h3>{copy.updateTitle}</h3>
              <p>{copy.updateLead}</p>
              <ol>
                {copy.updateSteps.map((step) => (
                  <li key={step}>
                    <Rich text={step} />
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        <section className="ext-section shell" id="safety" aria-labelledby="safety-title">
          <div className="section-head" data-reveal>
            <p className="kicker">{copy.safetyKicker}</p>
            <h2 id="safety-title" className="display">
              {copy.safetyTitle}
            </h2>
            <p className="serif-lead">{copy.safetyLead}</p>
          </div>
          <div className="ext-guide">
            <ul className="line-list ext-safety">
              {copy.safety.map((item) => (
                <li key={item.title} data-reveal>
                  <h3>{item.title}</h3>
                  <p>
                    <Rich text={item.text} />
                  </p>
                </li>
              ))}
            </ul>
            <div className="ext-panel" data-reveal>
              <h3>{copy.permissionsTitle}</h3>
              <dl className="ext-permissions">
                {copy.permissions.map((item) => (
                  <div key={item.title}>
                    <dt>{item.title}</dt>
                    <dd>{item.text}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        <section className="faq shell" id="help" aria-labelledby="help-title">
          <div className="section-head" data-reveal>
            <p className="kicker">{copy.helpKicker}</p>
            <h2 id="help-title" className="display">
              {copy.helpTitle}
            </h2>
          </div>
          <div className="faq-list">
            {copy.questions.map((item) => (
              <details key={item.question}>
                <summary>
                  {item.question}
                  <Icon name="plus" size={18} />
                </summary>
                <p>
                  <Rich text={item.answer} />
                </p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="footer-grid shell">
          <div className="footer-brand">
            <a className="brand" href={homeHref} aria-label={shared.home}>
              <Mark className="brand-mark" />
              <span>AelionBot</span>
            </a>
            <p>{shared.footerTagline}</p>
          </div>
          <nav aria-label={home.footerProduct}>
            <h3>{home.footerProduct}</h3>
            <a href={homeHref}>{shared.home}</a>
            <a href={`${homeHref}#download`}>{shared.download}</a>
            {sectionLinks.map((link) => (
              <a key={link.href} href={link.href}>
                {link.label}
              </a>
            ))}
          </nav>
          <nav aria-label={home.footerResources}>
            <h3>{home.footerResources}</h3>
            <a href={`/blog/?lang=${language}`}>{shared.blog}</a>
            <a href={site.repository} target="_blank" rel="noopener noreferrer">
              GitHub
            </a>
            <a href={`${site.repository}/releases`} target="_blank" rel="noopener noreferrer">
              {copy.releases}
            </a>
            <a href={`${site.repository}/issues`} target="_blank" rel="noopener noreferrer">
              {copy.feedback}
            </a>
          </nav>
        </div>
        <div className="footer-bottom shell">
          <span>© {new Date().getFullYear()} AelionBot</span>
          <span>v{version}</span>
        </div>
      </footer>
      <a className="to-top" href="#top" aria-label={home.backToTop}>
        <Icon name="up" size={16} />
      </a>
    </div>
  );
}
