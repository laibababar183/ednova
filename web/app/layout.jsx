import "@fontsource-variable/inter";
import "./design/tokens.css";
import "./design/ui.css";
import "./globals.css";

export const metadata = {
  title: "EDNOVA",
  description: "AI academic companion for Google Classroom",
};

/**
 * Root layout: font aur design system. Site ka app bar `(site)/layout.jsx` mein hai, takay meeting room
 * (`/meetings/[link]`) poori screen ka dark stage ho aur us mein header na aaye (M-04).
 */
export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
