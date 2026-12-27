import Link from "next/link";
import BackendStatus from "@/components/BackendStatus";
import Icon from "@/components/meeting/Icon";

// Landing ke feature cards (SRS Figure 5.1): sirf wo cheezein jo EDNOVA mein bani hui hain
const FEATURES = [
  {
    icon: "chat",
    title: "Smart Reading",
    text: "Ask questions about your lecture slides and course files.",
  },
  {
    icon: "refresh",
    title: "Classroom Sync",
    text: "Your Google Classroom courses, kept up to date.",
  },
  {
    icon: "copy",
    title: "Auto Quiz",
    text: "Generate practice questions from your lecture notes.",
  },
];

/** Landing ki sajawati tasveer (khuli kitab aur roshni); rang tokens se, screen readers se chhupi hui. */
function LandingPicture() {
  return (
    <svg
      className="landing-picture"
      viewBox="0 0 350 260"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <g fill="none" stroke="currentColor">
        <circle cx="175" cy="94" r="80" opacity="0.2" />
        <circle cx="175" cy="94" r="62" opacity="0.35" />
        <circle cx="175" cy="94" r="44" opacity="0.55" />
        <circle cx="175" cy="94" r="26" opacity="0.8" />
      </g>
      <circle cx="175" cy="94" r="10" fill="currentColor" />
      <path
        d="M175 206c-30-14-76-14-116 0v30c40-13 86-13 116 2 30-15 76-15 116-2v-30c-40-14-86-14-116 0Z"
        fill="var(--color-on-navy)"
        opacity="0.88"
      />
      <path d="M175 206v32" stroke="var(--color-navy)" strokeWidth="1.5" />
    </svg>
  );
}

/** Landing page (SRS Figure 5.1 jaisa look): sign in / register ke links aur backend status. */
export default function HomePage() {
  return (
    <main className="landing">
      <div className="stack landing-text">
        <p className="landing-badge">Built for Google Classroom</p>
        <h1>Your AI-Powered Google Classroom Companion</h1>
        <p className="landing-lead">
          EDNOVA is your AI academic companion. Chat with your course materials,
          make study notes and quizzes, and keep your courses in sync.
        </p>
        <section
          className="card stack landing-start"
          aria-labelledby="start-heading"
        >
          <h2 id="start-heading">Get Started Now</h2>
          <div className="row">
            <Link className="button" href="/login">
              Sign in
            </Link>
            <Link className="button secondary" href="/register">
              Create account
            </Link>
          </div>
          <BackendStatus />
        </section>
      </div>
      <div className="landing-art">
        <LandingPicture />
        {FEATURES.map((feature) => (
          <article className="landing-feature" key={feature.title}>
            <Icon name={feature.icon} size={22} />
            <h2>{feature.title}</h2>
            <p>{feature.text}</p>
          </article>
        ))}
      </div>
    </main>
  );
}
