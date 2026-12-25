import AppShell from "@/components/AppShell";

/**
 * Website pages ka layout: AppShell (top bar, signed-in pages par sidebar aur avatar menu). Meeting room
 * (/meetings) is group se bahar hai, takay wo poori screen ka dark stage rahe (M-04).
 */
export default function SiteLayout({ children }) {
  return <AppShell>{children}</AppShell>;
}
