import AppShell from "@/components/AppShell";

/**
 * Website pages ka layout: AppShell (top bar, signed-in pages par sidebar aur avatar menu).
 */
export default function SiteLayout({ children }) {
  return <AppShell>{children}</AppShell>;
}
