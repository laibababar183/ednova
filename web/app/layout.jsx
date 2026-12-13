import "./globals.css";

export const metadata = {
  title: "EDNOVA",
  description: "AI academic companion for Google Classroom",
};

/** Poori website ka root layout. */
export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
