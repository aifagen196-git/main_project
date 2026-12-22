import { useEffect } from "react";
import {
  ArrowRight,
  FileText,
  Linkedin,
  MapPin,
  MessageSquare,
  Search,
  Send,
  Users,
} from "lucide-react";
import SiteHeader from "./SiteHeader";
import SiteFooter from "./SiteFooter";

const SERVICES = [
  [Search, "Job matching", "Our software ranks open jobs against your resume and shows you why each one fits."],
  [FileText, "Resumes and cover letters", "We rebuild your resume around real job descriptions and write cover letters for the roles you want."],
  [Send, "Job applications", "On our marketing programs, your manager sends targeted applications for you every day."],
  [Users, "Recruiter outreach", "We contact recruiters on your behalf and follow up on your applications."],
  [MessageSquare, "Interview practice", "Mock interviews with structured feedback, so you walk in prepared."],
  [Linkedin, "LinkedIn and portfolio", "Premium members also get LinkedIn optimization and a portfolio website."],
];

const OFFICES = [
  ["Hyderabad", "India"],
  ["New Jersey", "USA"],
];

export default function AboutPage({ home, enter, go }) {
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  return (
    <div className="font-body text-slate-800 bg-white">
      <SiteHeader home={home} go={go} onCta={enter} active="about" />

      {/* HERO */}
      <section className="hero-bg">
        <div className="max-w-4xl mx-auto px-5 py-20 md:py-28 text-center">
          <h1 className="font-display text-4xl md:text-6xl font-extrabold text-slate-900">
            We help you land your next job
          </h1>
          <p className="text-lg text-slate-500 mt-5 max-w-2xl mx-auto">
            AIFAGen Labs combines job search software with a team of real people
            who prepare your profile, apply for you and get you ready for interviews.
          </p>
        </div>
      </section>

      {/* WHY WE DO THIS */}
      <section className="max-w-3xl mx-auto px-5 py-16 md:py-20">
        <h2 className="font-display text-3xl md:text-4xl font-extrabold text-slate-900 text-center">
          Why we do this
        </h2>
        <div className="mt-8 space-y-5 text-slate-500 leading-relaxed">
          <p>
            Looking for a job takes hours every day: finding the right openings,
            rewriting your resume, filling in the same forms and waiting for replies.
          </p>
          <p>
            We take on as much of that work as we can. Our software finds the
            jobs that fit you, and our team handles the parts that need a person.
            You keep your time for interviews.
          </p>
        </div>
      </section>

      {/* WHAT WE DO */}
      <section className="bg-brand-50">
        <div className="max-w-6xl mx-auto px-5 py-16 md:py-20">
          <h2 className="font-display text-3xl md:text-4xl font-extrabold text-slate-900 text-center">
            What we do
          </h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6 mt-12">
            {SERVICES.map(([Icon, title, body]) => (
              <div
                key={title}
                className="rounded-2xl bg-white border border-slate-200 shadow-sm p-6"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand text-white">
                  <Icon size={22} />
                </div>
                <h3 className="font-bold text-slate-900 mt-5">{title}</h3>
                <p className="text-sm text-slate-500 mt-2 leading-relaxed">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* WHERE WE ARE */}
      <section className="max-w-6xl mx-auto px-5 py-16 md:py-20">
        <h2 className="font-display text-3xl md:text-4xl font-extrabold text-slate-900 text-center">
          Where we are
        </h2>
        <div className="grid md:grid-cols-2 gap-6 mt-12">
          {OFFICES.map(([city, country]) => (
            <div
              key={city}
              className="rounded-2xl bg-white border border-slate-200 shadow-sm p-8 flex items-center gap-4"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand text-white shrink-0">
                <MapPin size={22} />
              </div>
              <div>
                <div className="font-display text-2xl font-extrabold text-slate-900">
                  {city}
                </div>
                <div className="text-slate-500">{country}</div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* GET STARTED */}
      <section className="bg-brand-50">
        <div className="max-w-4xl mx-auto px-5 py-20 text-center">
          <h2 className="font-display text-3xl md:text-4xl font-extrabold text-slate-900">
            Ready to start?
          </h2>
          <p className="text-slate-500 mt-4 max-w-xl mx-auto">
            Create your account and upload your resume to see the jobs that match it.
          </p>
          <button
            onClick={enter}
            className="mt-8 inline-flex items-center gap-2 rounded-xl px-7 py-3.5 text-base font-semibold text-white btn-brand transition shadow-sm"
          >
            Get started <ArrowRight size={18} />
          </button>
        </div>
      </section>

      <SiteFooter go={go} />
    </div>
  );
}
