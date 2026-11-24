import { useEffect, useRef, useState } from "react";
import { Menu, X, MessageSquare } from "lucide-react";
import { PRICING_CARDS } from "../../utils/plan";
import { COMMUNITY_WHATSAPP_URL, CONTACT_EMAIL, PHONE, PHONE_HREF, LOCATIONS, SOCIAL_LINKS } from "../../data/site";
import { useCountUp, useInView } from "../../hooks/useCountUp";
import "./landing.css";

/* The home page. Written to read like a person made it: plain words about
 * what AIFAGen actually does, real numbers only (job pool, sources, plan
 * contents from utils/plan.js), no stock "trusted by" logos or invented
 * user counts. Styles live in landing.css (.lp-*). */

const WHATSAPP_CONNECT =
  "https://wa.me/918978939314?text=Hi%2C%20I%27m%20interested%20in%20AIFAGen%20and%20would%20like%20to%20connect.";

function Check() {
  return (
    <svg className="lp-check" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M4.5 10.5l3.5 3.5 7.5-8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Fade sections in once as they scroll into view.
function useReveal() {
  const ref = useRef(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    const items = root.querySelectorAll(".lp-reveal");
    if (!("IntersectionObserver" in window)) {
      items.forEach((el) => el.classList.add("is-in"));
      return undefined;
    }
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && (e.target.classList.add("is-in"), io.unobserve(e.target))),
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" },
    );
    items.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return ref;
}

function Count({ to, suffix = "", start = true, duration }) {
  const v = useCountUp(to, { start, duration });
  return <>{(v ?? 0).toLocaleString("en-US")}{suffix}</>;
}

// Gentle depth on wide screens: the shortlist and the note drift at
// different speeds as the page scrolls.
function useParallax() {
  const sheet = useRef(null);
  const note = useRef(null);
  useEffect(() => {
    const wide = window.matchMedia?.("(min-width: 1024px)");
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!wide?.matches || reduce?.matches) return undefined;
    let raf = 0;
    const on = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const y = Math.min(window.scrollY, 900);
        if (sheet.current) sheet.current.style.transform = `translate3d(0, ${(-y * 0.05).toFixed(1)}px, 0)`;
        if (note.current) note.current.style.transform = `translate3d(0, ${(-y * 0.11).toFixed(1)}px, 0)`;
      });
    };
    window.addEventListener("scroll", on, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", on);
    };
  }, []);
  return { sheet, note };
}

function scrollToId(e, id, close) {
  e.preventDefault();
  close?.();
  const el = document.getElementById(id);
  if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 72, behavior: "smooth" });
}

/* ------------------------------------------------------------------ nav */
function Nav({ enter }) {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  const links = [
    ["How it works", "how"],
    ["What you get", "offer"],
    ["Plans", "plans"],
    ["FAQ", "faq"],
  ];
  return (
    <header className="lp-nav" data-scrolled={scrolled || open}>
      <div className="lp-wrap flex items-center gap-6" style={{ height: 68 }}>
        <a href="/" onClick={(e) => scrollToId(e, "top")} className="flex items-center gap-2.5 no-underline" style={{ color: "var(--lp-ink)" }}>
          <img src="/logo.png" alt="" width="30" height="30" style={{ objectFit: "contain" }} />
          <span className="lp-serif" style={{ fontSize: 22, fontWeight: 650 }}>AIFAGen</span>
        </a>
        <nav className="hidden md:flex items-center gap-7 ml-6" aria-label="Sections">
          {links.map(([label, id]) => (
            <a key={id} href={`#${id}`} className="lp-navlink" onClick={(e) => scrollToId(e, id)}>{label}</a>
          ))}
        </nav>
        <div className="ml-auto hidden md:flex items-center gap-3">
          <a href={WHATSAPP_CONNECT} target="_blank" rel="noopener noreferrer" className="lp-navlink" style={{ fontSize: 14.5 }}>
            Talk to us
          </a>
          <button onClick={enter} className="lp-btn lp-btn-line lp-btn-sm">Log in</button>
          <button onClick={enter} className="lp-btn lp-btn-ink lp-btn-sm">Start free trial</button>
        </div>
        <button
          className="md:hidden ml-auto grid place-items-center"
          style={{ width: 40, height: 40, borderRadius: 10, color: "var(--lp-ink)", background: "transparent", border: 0 }}
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
        >
          {open ? <X size={22} /> : <Menu size={22} />}
        </button>
      </div>
      {open && (
        <div className="md:hidden lp-wrap pb-5" style={{ borderTop: "1px solid var(--lp-rule)" }}>
          <div className="flex flex-col py-2">
            {links.map(([label, id]) => (
              <a key={id} href={`#${id}`} className="lp-navlink" style={{ padding: "12px 0", fontSize: 17 }} onClick={(e) => scrollToId(e, id, () => setOpen(false))}>
                {label}
              </a>
            ))}
            <a href={WHATSAPP_CONNECT} target="_blank" rel="noopener noreferrer" className="lp-navlink" style={{ padding: "12px 0", fontSize: 17 }}>
              Talk to us on WhatsApp
            </a>
          </div>
          <div className="grid grid-cols-2 gap-3 pt-2">
            <button onClick={enter} className="lp-btn lp-btn-line">Log in</button>
            <button onClick={enter} className="lp-btn lp-btn-ink">Start free trial</button>
          </div>
        </div>
      )}
    </header>
  );
}

/* ------------------------------------------------------------------ hero */
const SHORTLIST = [
  { role: "Senior DevOps Engineer", where: "Series B fintech · Remote, US", fit: 96, why: "Kubernetes, Terraform, AWS — 6 of 7 required skills" },
  { role: "Platform Engineer", where: "Healthcare SaaS · Austin, TX", fit: 91, why: "CI/CD and on-call experience match; 5 yrs asked, you have 6" },
  { role: "Site Reliability Engineer", where: "Logistics company · Hybrid, NJ", fit: 87, why: "Strong on observability; Go is a nice-to-have you can learn" },
];

function Hero({ enter }) {
  const { sheet, note } = useParallax();
  return (
    <section id="top" className="lp-wrap" style={{ paddingTop: "clamp(40px, 7vw, 96px)", paddingBottom: "clamp(56px, 8vw, 112px)" }}>
      <div className="grid gap-14 lg:gap-16 items-center lg:grid-cols-[1.08fr_.92fr]">
        <div>
          <p className="lp-eyebrow lp-rise">AIFAGen Labs · Hyderabad &amp; New Jersey</p>
          <h1 className="lp-h1" style={{ margin: "22px 0 0" }}>
            <span className="lp-line"><span style={{ animationDelay: "80ms" }}>A job search team,</span></span>
            <span className="lp-line">
              <span style={{ animationDelay: "210ms" }}><span className="lp-em">not another</span> job board.</span>
            </span>
          </h1>
          <p className="lp-lede lp-rise" style={{ margin: "26px 0 0", maxWidth: 560, animationDelay: "420ms" }}>
            Upload your resume and we match it against tens of thousands of live openings, pulled straight from
            company career pages. On our marketing programs, a dedicated manager also applies for you, reaches out
            to recruiters and gets you ready for interviews.
          </p>
          <div className="flex flex-wrap items-center gap-3 lp-rise" style={{ marginTop: 34, animationDelay: "560ms" }}>
            <button onClick={enter} className="lp-btn lp-btn-ink">Start your 7-day free trial <span className="lp-arrow" aria-hidden="true">→</span></button>
            <a href="#plans" onClick={(e) => scrollToId(e, "plans")} className="lp-btn lp-btn-line">See plans &amp; prices</a>
          </div>
          <ul className="flex flex-col sm:flex-row sm:flex-wrap gap-x-5 gap-y-1.5 lp-rise" style={{ animationDelay: "680ms", margin: "26px 0 0", padding: 0, listStyle: "none", fontSize: 14, color: "var(--lp-ink-3)" }}>
            <li>Pay once — nothing renews</li>
            <li aria-hidden="true" className="hidden sm:block">·</li>
            <li>US roles, 30 career areas</li>
            <li aria-hidden="true" className="hidden sm:block">·</li>
            <li>Real people on every program</li>
          </ul>
        </div>

        {/* An example shortlist, drawn like a printed sheet with a sticky note. */}
        <figure className="relative" style={{ margin: 0, paddingRight: 8, paddingBottom: 8 }}>
          <div ref={sheet} style={{ willChange: "transform" }}>
          <div className="lp-sheet lp-sheet-in" style={{ padding: "22px 22px 8px" }}>
            <div className="flex items-baseline justify-between gap-3" style={{ paddingBottom: 14, borderBottom: "1px solid var(--lp-rule)" }}>
              <div>
                <div className="lp-serif" style={{ fontSize: 21, fontWeight: 560 }}>Your shortlist</div>
                <div style={{ fontSize: 13, color: "var(--lp-ink-3)", marginTop: 2 }}>Tuesday morning · from your resume</div>
              </div>
              <span style={{ fontSize: 12, fontWeight: 650, color: "var(--lp-moss)", background: "var(--lp-moss-wash)", borderRadius: 999, padding: "4px 10px" }}>
                3 new today
              </span>
            </div>
            <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {SHORTLIST.map((j, i) => (
                <li key={j.role} className="grid grid-cols-[auto_1fr_auto] gap-x-4 lp-row" style={{ animationDelay: `${700 + i * 140}ms`, padding: "16px 0", borderBottom: i < SHORTLIST.length - 1 ? "1px dashed var(--lp-rule)" : "none" }}>
                  <span className="lp-num" style={{ fontSize: 20, lineHeight: 1.2 }}>{i + 1}.</span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 15.5, fontWeight: 650 }}>{j.role}</div>
                    <div style={{ fontSize: 13, color: "var(--lp-ink-3)", marginTop: 2 }}>{j.where}</div>
                    <div style={{ fontSize: 13, color: "var(--lp-ink-2)", marginTop: 8, lineHeight: 1.5 }}>{j.why}</div>
                  </div>
                  <div className="text-right">
                    <div className="lp-serif" style={{ fontSize: 26, fontWeight: 560, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}><Count to={j.fit} duration={1400 + i * 200} /></div>
                    <div style={{ fontSize: 11.5, color: "var(--lp-ink-3)", marginTop: 3 }}>fit</div>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          </div>
          <div ref={note} className="hidden sm:block" style={{ position: "absolute", left: -26, bottom: -30, width: 196, willChange: "transform" }}>
          <div
            className="lp-note lp-note-in"
            style={{ padding: "14px 16px", fontSize: 13.5, lineHeight: 1.45 }}
          >
            <strong style={{ display: "block", marginBottom: 3 }}>From your manager</strong>
            Applied to all three, plus 49 more. Recruiter at #2 replied — call Thursday.
          </div>
          </div>
          <figcaption style={{ fontSize: 12, color: "var(--lp-ink-3)", marginTop: 44, textAlign: "right" }}>
            An example. Your shortlist depends on your resume.
          </figcaption>
        </figure>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ sources */
const SOURCES = ["Greenhouse", "Lever", "Ashby", "Workday", "SmartRecruiters", "Rippling", "Oracle", "Jobvertise", "and 30+ more"];

function Sources() {
  const ref = useRef(null);
  const seen = useInView(ref, 0.4);
  return (
    <section style={{ borderTop: "1px solid var(--lp-rule)", borderBottom: "1px solid var(--lp-rule)", background: "var(--lp-paper-2)" }}>
      <div className="lp-wrap grid gap-6 md:grid-cols-[minmax(0,320px)_1fr] md:items-center" style={{ paddingTop: 30, paddingBottom: 30 }}>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.55, color: "var(--lp-ink-2)" }}>
          <strong ref={ref} style={{ color: "var(--lp-ink)", fontVariantNumeric: "tabular-nums" }}><Count to={40000} suffix="+" start={seen} duration={1600} /> live openings</strong>, read from company career pages and refreshed through the day.
        </p>
        <ul className="flex flex-wrap gap-x-6 gap-y-2" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {SOURCES.map((s) => (
            <li key={s} className="lp-serif" style={{ fontSize: 19, color: s.startsWith("and") ? "var(--lp-ink-3)" : "var(--lp-ink-2)", fontStyle: s.startsWith("and") ? "italic" : "normal" }}>
              {s}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ how it works */
const STEPS = [
  ["Send us your resume", "Sign up and upload a PDF or Word file. We read your skills, years of experience and the roles you're aiming for."],
  ["Get a ranked shortlist", "Within minutes you see matching openings, each with a fit score and the reasons behind it — what lines up and what's missing."],
  ["We apply and follow up", "On the marketing programs your manager sends tailored applications every day and reaches out to recruiters on your behalf."],
  ["Walk in prepared", "Mock interviews with structured feedback, resume updates as the market responds, and mentor calls on Premium."],
];

function HowItWorks() {
  const list = useRef(null);
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    const items = list.current ? [...list.current.querySelectorAll(".lp-step")] : [];
    if (!items.length || !("IntersectionObserver" in window)) return undefined;
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && setCurrent(Number(e.target.dataset.i))),
      { rootMargin: "-45% 0px -45% 0px" },
    );
    items.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return (
    <section id="how" className="lp-wrap" style={{ paddingTop: "clamp(64px, 9vw, 120px)", paddingBottom: "clamp(56px, 8vw, 104px)" }}>
      <div className="grid gap-10 lg:grid-cols-[.8fr_1.2fr]">
        <div className="lp-reveal">
          <p className="lp-eyebrow">How it works</p>
          <h2 className="lp-h2" style={{ margin: "18px 0 0" }}>
            From resume to interview, <span className="lp-em">step by step.</span>
          </h2>
          <p className="lp-body" style={{ margin: "18px 0 0", maxWidth: 420 }}>
            The app does the searching and sorting. On the programs, people do the legwork that software can't — and tell
            you honestly what to fix.
          </p>
        </div>
        <ol ref={list} className="grid gap-0" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {STEPS.map(([t, d], i) => (
            <li key={t} data-i={i} className={`lp-reveal lp-step grid grid-cols-[64px_1fr] gap-4 ${current === i ? "is-current" : ""}`} style={{ padding: "24px 0", borderTop: "1px solid var(--lp-rule)", transitionDelay: `${i * 60}ms` }}>
              <span className="lp-num" style={{ fontSize: 34, lineHeight: 1 }}>{String(i + 1).padStart(2, "0")}</span>
              <div>
                <h3 className="lp-h3" style={{ margin: 0, fontSize: 22 }}>{t}</h3>
                <p className="lp-body" style={{ margin: "8px 0 0" }}>{d}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ offer */
const APP_FEATURES = [
  "Job matches ranked against your resume, with the reasons shown",
  "Resume feedback and an ATS score, plus an improved draft to download",
  "An application tracker: applied, interviewing, assessment, offer",
  "Saved jobs, filters for remote, experience and job type",
  "A help chat with our team, right inside the app",
];
const TEAM_FEATURES = [
  "A dedicated marketing manager for your profile",
  "50+ targeted applications every day",
  "Resume rebuilt around 70–80 real job descriptions",
  "Custom cover letters and recruiter outreach on top US job boards",
  "Mock interviews with structured feedback",
  "Premium adds mentor calls, LinkedIn and portfolio work, and immigration support",
];

function Offer() {
  return (
    <section id="offer" style={{ background: "var(--lp-paper-2)", borderTop: "1px solid var(--lp-rule)", borderBottom: "1px solid var(--lp-rule)" }}>
      <div className="lp-wrap" style={{ paddingTop: "clamp(64px, 9vw, 112px)", paddingBottom: "clamp(64px, 9vw, 112px)" }}>
        <div className="lp-reveal" style={{ maxWidth: 680 }}>
          <p className="lp-eyebrow">What you get</p>
          <h2 className="lp-h2" style={{ margin: "18px 0 0" }}>Software for the search. <span className="lp-em">People for the rest.</span></h2>
        </div>
        <div className="grid gap-5 md:grid-cols-2" style={{ marginTop: 44 }}>
          {[
            ["The AIFAGen app", "On every plan, including the free trial.", APP_FEATURES],
            ["Your program team", "On the Job Marketing and Acceleration programs.", TEAM_FEATURES],
          ].map(([title, sub, items], k) => (
            <div key={title} className="lp-card lp-reveal" style={{ padding: "clamp(24px, 3vw, 36px)", transitionDelay: `${k * 80}ms` }}>
              <h3 className="lp-h3" style={{ margin: 0 }}>{title}</h3>
              <p style={{ margin: "6px 0 0", fontSize: 14, color: "var(--lp-ink-3)" }}>{sub}</p>
              <ul style={{ listStyle: "none", margin: "22px 0 0", padding: 0 }}>
                {items.map((f) => (
                  <li key={f} className="flex gap-3" style={{ padding: "11px 0", borderTop: "1px solid var(--lp-rule-soft)", fontSize: 15, lineHeight: 1.5, color: "var(--lp-ink-2)" }}>
                    <Check />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ plans */
function Plans({ enter }) {
  return (
    <section id="plans" className="lp-wrap" style={{ paddingTop: "clamp(64px, 9vw, 120px)", paddingBottom: "clamp(48px, 7vw, 88px)" }}>
      <div className="lp-reveal grid gap-6 md:grid-cols-[1fr_auto] md:items-end">
        <div style={{ maxWidth: 640 }}>
          <p className="lp-eyebrow">Plans</p>
          <h2 className="lp-h2" style={{ margin: "18px 0 0" }}>Pick the level of help <span className="lp-em">you want.</span></h2>
        </div>
        <p style={{ margin: 0, fontSize: 14.5, color: "var(--lp-ink-3)", maxWidth: 320 }}>
          Prices in USD. You pay once; nothing renews on its own. Start with a 7-day free trial of Basic.
        </p>
      </div>
      <div className="grid gap-5 lg:grid-cols-3" style={{ marginTop: 40, alignItems: "stretch" }}>
        {PRICING_CARDS.map((p, k) => {
          const ink2 = p.popular ? "color-mix(in srgb, var(--lp-on-band) 78%, transparent)" : "var(--lp-ink-2)";
          const ink3 = p.popular ? "color-mix(in srgb, var(--lp-on-band) 60%, transparent)" : "var(--lp-ink-3)";
          return (
          <article
            key={`${p.name}-${p.periodTag}`}
            className={`lp-card lp-reveal flex flex-col ${p.popular ? "lp-plan-popular" : ""}`}
            style={{ padding: "clamp(24px, 2.6vw, 32px)", transitionDelay: `${k * 70}ms` }}
          >
            <div className="flex items-center justify-between gap-3">
              <h3 className="lp-h3" style={{ margin: 0 }}>{p.name}</h3>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: ink3 }}>
                {p.popular ? "Most chosen · " : ""}{p.periodTag}
              </span>
            </div>
            <p style={{ margin: "8px 0 0", fontSize: 14.5, lineHeight: 1.5, color: ink2, minHeight: "3em" }}>{p.tagline}</p>
            <div className="flex items-baseline gap-1.5" style={{ marginTop: 18 }}>
              <span className="lp-serif" style={{ fontSize: 48, fontWeight: 560, lineHeight: 1 }}>${p.price.toLocaleString("en-US")}</span>
              <span style={{ fontSize: 14, color: ink3 }}>{p.billingCycle === "monthly" ? "/ month" : "once"}</span>
            </div>
            <ul style={{ listStyle: "none", margin: "22px 0 0", padding: 0, flex: 1 }}>
              {p.featuresIntro && <li style={{ fontSize: 14, fontWeight: 650, padding: "4px 0 8px" }}>{p.featuresIntro}</li>}
              {p.features.map((f) => (
                <li key={f} className="flex gap-3" style={{ padding: "7px 0", fontSize: 14.5, lineHeight: 1.5, color: ink2 }}>
                  <Check />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
            <button
              onClick={enter}
              className={`lp-btn ${p.popular ? "" : "lp-btn-line"}`}
              style={{ marginTop: 26, width: "100%", ...(p.popular ? { background: "var(--lp-on-band)", color: "var(--lp-band)" } : {}) }}
            >
              {p.billingCycle === "monthly" ? "Start with Basic" : `Choose ${p.name}`}
            </button>
          </article>
          );
        })}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ faq */
const FAQS = [
  ["Is there a free trial?", "Yes. New accounts can try Basic free for 7 days, once. After that you pay once when you choose a plan, and it never renews automatically."],
  ["Which roles do you cover?", "US roles across 30 career areas — mostly tech (software, data, cloud and DevOps, QA, SAP, Salesforce and more), plus supply chain, project management and design."],
  ["Who actually applies for me?", "On the Job Marketing and Acceleration programs, a dedicated marketing manager on our team. On the monthly Basic plan you get the app and resume help, and you apply yourself."],
  ["Can I change my plan later?", "Yes. Pick a new plan any time from Billing — it applies right away, and any time you have left is kept."],
  ["How do I pay?", "All major credit and debit cards, processed securely by Razorpay."],
];

function FAQ() {
  const [open, setOpen] = useState(0);
  return (
    <section id="faq" className="lp-wrap" style={{ paddingTop: "clamp(48px, 7vw, 88px)", paddingBottom: "clamp(64px, 9vw, 112px)" }}>
      <div className="grid gap-10 lg:grid-cols-[.8fr_1.2fr]">
        <div className="lp-reveal">
          <p className="lp-eyebrow">Questions</p>
          <h2 className="lp-h2" style={{ margin: "18px 0 0" }}>Good to know.</h2>
          <p className="lp-body" style={{ margin: "16px 0 0" }}>
            Something else? <a className="lp-link" href={WHATSAPP_CONNECT} target="_blank" rel="noopener noreferrer">Message us on WhatsApp</a>.
          </p>
        </div>
        <div>
          {FAQS.map(([q, a], i) => {
            const isOpen = open === i;
            return (
              <div key={q} className="lp-reveal" style={{ borderTop: "1px solid var(--lp-rule)", ...(i === FAQS.length - 1 ? { borderBottom: "1px solid var(--lp-rule)" } : {}) }}>
                <button
                  type="button"
                  onClick={() => setOpen(isOpen ? -1 : i)}
                  aria-expanded={isOpen}
                  aria-controls={`faq-${i}`}
                  className="flex items-center gap-4 w-full text-left"
                  style={{ padding: "22px 0", background: "transparent", border: 0, cursor: "pointer", color: "var(--lp-ink)" }}
                >
                  <span className="lp-serif" style={{ flex: 1, fontSize: 20, fontWeight: 560 }}>{q}</span>
                  <span className="lp-plus" aria-hidden="true" style={{ fontSize: 24, lineHeight: 1, color: "var(--lp-accent-ink)" }}>+</span>
                </button>
                <div id={`faq-${i}`} className="lp-acc" data-open={isOpen} role="region">
                  <div>
                    <p className="lp-body" style={{ margin: 0, padding: "0 40px 24px 0" }}>{a}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ closing */
function Closing({ enter }) {
  return (
    <section style={{ background: "var(--lp-band)", color: "var(--lp-on-band)" }}>
      <div className="lp-wrap grid gap-12 lg:grid-cols-[1.2fr_.8fr] lg:items-end" style={{ paddingTop: "clamp(64px, 9vw, 112px)", paddingBottom: "clamp(64px, 9vw, 112px)" }}>
        <div>
          <h2 className="lp-h2" style={{ margin: 0, color: "inherit", fontSize: "clamp(34px, 5vw, 60px)" }}>
            Your next role is out there. <span style={{ fontStyle: "italic", fontWeight: 400, opacity: 0.8 }}>Let's go find it.</span>
          </h2>
          <div className="flex flex-wrap gap-3" style={{ marginTop: 32 }}>
            <button onClick={enter} className="lp-btn" style={{ background: "var(--lp-on-band)", color: "var(--lp-band)" }}>Start your free trial <span className="lp-arrow" aria-hidden="true">→</span></button>
            <a href={WHATSAPP_CONNECT} target="_blank" rel="noopener noreferrer" className="lp-btn" style={{ border: "1px solid color-mix(in srgb, var(--lp-on-band) 35%, transparent)", color: "var(--lp-on-band)" }}>
              Talk to us first
            </a>
          </div>
        </div>
        <div style={{ borderTop: "1px solid color-mix(in srgb, var(--lp-on-band) 25%, transparent)", paddingTop: 22 }}>
          <div className="lp-serif" style={{ fontSize: 22, fontWeight: 560 }}>Join the community</div>
          <p style={{ margin: "8px 0 0", fontSize: 15, lineHeight: 1.6, opacity: 0.8 }}>
            Job alerts, resume tips and a place to ask questions. Free, on WhatsApp.
          </p>
          <a href={COMMUNITY_WHATSAPP_URL} target="_blank" rel="noopener noreferrer" className="lp-btn lp-btn-sm" style={{ marginTop: 16, border: "1px solid color-mix(in srgb, var(--lp-on-band) 35%, transparent)", color: "var(--lp-on-band)" }}>
            <MessageSquare size={16} /> Join on WhatsApp
          </a>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ footer */
function Footer({ go }) {
  const open = (e, page) => {
    e.preventDefault();
    go?.(page);
  };
  return (
    <footer style={{ background: "var(--lp-paper)", borderTop: "1px solid var(--lp-rule)" }}>
      <div className="lp-wrap grid gap-10 md:grid-cols-[1.3fr_1fr_1fr]" style={{ paddingTop: 56, paddingBottom: 40 }}>
        <div>
          <div className="flex items-center gap-2.5">
            <img src="/logo.png" alt="" width="28" height="28" style={{ objectFit: "contain" }} />
            <span className="lp-serif" style={{ fontSize: 21, fontWeight: 650 }}>AIFAGen Labs</span>
          </div>
          <p className="lp-body" style={{ margin: "14px 0 0", maxWidth: 340, fontSize: 14.5 }}>
            Job matching software and a hands-on job search team, from Hyderabad and New Jersey.
          </p>
        </div>
        <div style={{ fontSize: 14.5, lineHeight: 2 }}>
          <div style={{ fontWeight: 650, marginBottom: 6 }}>Contact</div>
          <a className="lp-link" style={{ fontWeight: 500 }} href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          <br />
          <a className="lp-link" style={{ fontWeight: 500 }} href={PHONE_HREF}>{PHONE}</a>
          <div style={{ color: "var(--lp-ink-3)" }}>{LOCATIONS.join(" · ")}</div>
        </div>
        <div style={{ fontSize: 14.5, lineHeight: 2 }}>
          <div style={{ fontWeight: 650, marginBottom: 6 }}>Elsewhere</div>
          {SOCIAL_LINKS.map(([label, href]) => (
            <div key={label}>
              <a className="lp-link" style={{ fontWeight: 500 }} href={href} target="_blank" rel="noopener noreferrer">{label}</a>
            </div>
          ))}
        </div>
      </div>
      <div className="lp-wrap flex flex-wrap items-center gap-x-6 gap-y-2" style={{ paddingTop: 18, paddingBottom: 28, borderTop: "1px solid var(--lp-rule)", fontSize: 13, color: "var(--lp-ink-3)" }}>
        <span>© {new Date().getFullYear()} AIFAGen Labs Pvt. Ltd.</span>
        <a href="/privacy" onClick={(e) => open(e, "privacy")} style={{ color: "inherit" }}>Privacy Policy</a>
        <a href="/terms" onClick={(e) => open(e, "terms")} style={{ color: "inherit" }}>Terms &amp; Conditions</a>
        <a href="#" onClick={(e) => open(e, "about")} style={{ color: "inherit" }}>About</a>
        <a href="#" onClick={(e) => open(e, "contact")} style={{ color: "inherit" }}>Contact</a>
      </div>
    </footer>
  );
}

export default function LandingPage({ enter, go }) {
  const ref = useReveal();
  return (
    <div className="lp" ref={ref}>
      <Nav enter={enter} />
      <main>
        <Hero enter={enter} />
        <Sources />
        <HowItWorks />
        <Offer />
        <Plans enter={enter} />
        <FAQ />
        <Closing enter={enter} />
      </main>
      <Footer go={go} />
    </div>
  );
}
