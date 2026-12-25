import "@fontsource-variable/inter";
import "./design/tokens.css";
import "./design/ui.css";
import "./globals.css";
import { THEME_SCRIPT } from "@/lib/theme";

export const metadata = {
  title: "EDNOVA",
  description: "AI academic companion for Google Classroom",
};

/**
 * Root layout: font, design system aur theme (default dark; Settings se light/system). Site ka app bar `(site)/layout.jsx` mein hai, takay meeting room
 * (`/meetings/[link]`) poori screen ka dark stage ho aur us mein header na aaye (M-04).
 */
export default function RootLayout({ children }) {
  return (
    // Default dark (extension jaisa); saved pasand head ka script paint se pehle lagata hai
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
