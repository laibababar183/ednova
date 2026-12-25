import Link from "next/link";

/** Website ke pages ka layout: navy app bar (design system). Meeting room (/meetings) is se bahar hai. */
export default function SiteLayout({ children }) {
  return (
    <>
      <header className="app-bar">
        <Link href="/" className="app-brand" aria-label="EDNOVA home">
          <span className="app-logo" aria-hidden="true">
            E
          </span>
          EDNOVA
        </Link>
      </header>
      {children}
    </>
  );
}
