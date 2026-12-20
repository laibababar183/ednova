import Link from "next/link";
import "@fontsource-variable/inter";
import "./design/tokens.css";
import "./design/ui.css";
import "./globals.css";

export const metadata = {
  title: "EDNOVA",
  description: "AI academic companion for Google Classroom",
};

/** Poori website ka root layout: navy app bar (design system) aur page. */
export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <header className="app-bar">
          <Link href="/" className="app-brand" aria-label="EDNOVA home">
            <span className="app-logo" aria-hidden="true">
              E
            </span>
            EDNOVA
          </Link>
        </header>
        {children}
      </body>
    </html>
  );
}
