"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "@/components/meeting/Icon";
import { initialOf } from "@/components/meeting/layout";
import { apiRequest } from "@/lib/api";
import { COURSES_CHANGED } from "@/lib/courseEvents";
import { clearToken, getToken } from "@/lib/auth";

// Sidebar sirf in pages par (signed-in app). Login, register, home aur extension connect par sirf top bar.
const APP_PATHS = ["/dashboard", "/courses", "/performance", "/settings"];
const COLLAPSE_KEY = "ednova_sidebar_collapsed";
// Is se chhoti screen par sidebar overlay ki tarah khulta hai (globals.css ka breakpoint bhi yahi)
const MOBILE_QUERY = "(max-width: 768px)";

/** Kya ye page signed-in app ka hissa hai (sidebar wala)? */
export function isAppPath(pathname) {
  return APP_PATHS.some((p) => pathname === p || pathname?.startsWith(`${p}/`));
}

/** Chhoti screen hai? (tests apna function dete hain) */
function defaultIsMobile() {
  return Boolean(globalThis.matchMedia?.(MOBILE_QUERY).matches);
}

/** Desktop par sidebar chhota (sirf icons) rakhne ki pasand (isi browser mein). */
function readCollapsed() {
  try {
    return globalThis.localStorage?.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Website ka app shell (design system, user ka manzoor kiya layout): top bar (hamburger, EDNOVA logo, avatar
 * menu) aur left sidebar (Home, "Enrolled" courses, Settings, Sign out). Sirf bani hui cheezein; koi placeholder
 * nahi. Data mojooda API se sirf padha jata hai: GET /api/auth/me (avatar) aur GET /api/courses (FR-005,
 * sidebar ki list). Session na ho ya 401 aaye to sidebar nahi dikhta; page khud sign in par bhejta hai.
 * Mobile par sidebar overlay: Escape ya parde par click se band, focus andar jata aur wapas hamburger par aata hai.
 */
export default function AppShell({ children, isMobile = defaultIsMobile }) {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const [signedIn, setSignedIn] = useState(false);
  const [user, setUser] = useState(null);
  const [courses, setCourses] = useState([]);
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef(null);
  const drawerRef = useRef(null);
  const avatarRef = useRef(null);
  const wasOpen = useRef(false);
  const showSidebar = signedIn && isAppPath(pathname);

  useEffect(() => {
    setCollapsed(readCollapsed());
  }, []);

  // Har page badalne par session check aur sidebar ka data (Google connect ke baad naye courses bhi aa jayen)
  useEffect(() => {
    const active = Boolean(getToken()) && isAppPath(pathname);
    setSignedIn(active);
    setDrawerOpen(false);
    setMenuOpen(false);
    if (!active) return undefined;
    let cancelled = false;
    Promise.all([apiRequest("/api/auth/me"), apiRequest("/api/courses")])
      .then(([me, list]) => {
        if (cancelled) return;
        setUser(me);
        setCourses(list.courses || []);
      })
      .catch(() => {
        if (!cancelled) setSignedIn(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  // Hide class: kisi page par class hide/unhide ho to sidebar ki list dobara (hidden classes is mein nahi aatin)
  useEffect(() => {
    if (!signedIn) return undefined;
    let cancelled = false;
    /** Sidebar ki course list dobara laata hai. */
    const reload = () => {
      apiRequest("/api/courses")
        .then((list) => {
          if (!cancelled) setCourses(list.courses || []);
        })
        .catch(() => {});
    };
    window.addEventListener(COURSES_CHANGED, reload);
    return () => {
      cancelled = true;
      window.removeEventListener(COURSES_CHANGED, reload);
    };
  }, [signedIn]);

  // Mobile drawer khule to focus pehle link par, band ho to wapas hamburger par
  useEffect(() => {
    if (drawerOpen) {
      drawerRef.current?.querySelector("a, button")?.focus();
    } else if (wasOpen.current) {
      menuButtonRef.current?.focus();
    }
    wasOpen.current = drawerOpen;
  }, [drawerOpen]);

  /** Hamburger: mobile par overlay kholta/band, desktop par sidebar chhota/bara (pasand yaad rehti hai). */
  const toggleSidebar = () => {
    if (isMobile()) {
      setDrawerOpen((open) => !open);
      return;
    }
    setCollapsed((current) => {
      try {
        globalThis.localStorage?.setItem(COLLAPSE_KEY, current ? "0" : "1");
      } catch {
        // pasand yaad na rahe to bhi sidebar chale
      }
      return !current;
    });
  };

  /** Session token mita kar sign in par (pehle jaisa sign out). */
  const signOut = useCallback(() => {
    clearToken();
    setSignedIn(false);
    router.replace("/login");
  }, [router]);

  /** Escape: avatar menu, phir mobile drawer band. */
  const onKeyDown = (event) => {
    if (event.key !== "Escape") return;
    if (menuOpen) {
      setMenuOpen(false);
      avatarRef.current?.focus();
    } else if (drawerOpen) {
      setDrawerOpen(false);
    }
  };

  const shellClass = [
    "app-shell",
    showSidebar ? "with-sidebar" : "",
    collapsed ? "collapsed" : "",
    drawerOpen ? "drawer-open" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={shellClass} onKeyDown={onKeyDown}>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="app-bar">
        {showSidebar && (
          <button
            ref={menuButtonRef}
            type="button"
            className="app-icon-button"
            aria-label="Main menu"
            aria-controls="app-sidebar"
            aria-expanded={isMobile() ? drawerOpen : !collapsed}
            onClick={toggleSidebar}
          >
            <Icon name="menu" />
          </button>
        )}
        <Link
          href={showSidebar ? "/dashboard" : "/"}
          className="app-brand"
          aria-label="EDNOVA home"
        >
          <span className="app-logo" aria-hidden="true">
            E
          </span>
          EDNOVA
        </Link>
        {showSidebar && user && (
          <div className="app-account">
            <button
              ref={avatarRef}
              type="button"
              className="avatar app-avatar"
              aria-label={`Account: ${user.name}`}
              aria-haspopup="true"
              aria-expanded={menuOpen}
              aria-controls="account-menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              {initialOf(user.name)}
            </button>
            {menuOpen && (
              <div
                id="account-menu"
                className="app-menu"
                role="group"
                aria-label="Account"
              >
                <div className="app-menu-user">
                  <span className="avatar avatar-lg" aria-hidden="true">
                    {initialOf(user.name)}
                  </span>
                  <div>
                    <p className="app-menu-name">{user.name}</p>
                    <p className="muted app-menu-email">{user.email}</p>
                  </div>
                </div>
                <Link href="/settings" className="app-menu-item">
                  <Icon name="settings" size={18} />
                  Settings
                </Link>
                <button
                  type="button"
                  className="app-menu-item"
                  onClick={signOut}
                >
                  <Icon name="signOut" size={18} />
                  Sign out
                </button>
              </div>
            )}
          </div>
        )}
      </header>

      {showSidebar && (
        <>
          <nav
            id="app-sidebar"
            ref={drawerRef}
            className="app-sidebar"
            aria-label="Main"
          >
            <p className="side-brand muted">
              <strong>EDNOVA AI</strong>
              Academic Companion
            </p>
            <ul className="plain-list">
              <li>
                <Link
                  href="/dashboard"
                  className="side-link"
                  aria-current={pathname === "/dashboard" ? "page" : undefined}
                  title="Home"
                >
                  <span className="side-icon" aria-hidden="true">
                    <Icon name="home" size={20} />
                  </span>
                  <span className="side-label">Home</span>
                </Link>
              </li>
            </ul>
            <h2 className="side-heading" id="enrolled-heading">
              Enrolled
            </h2>
            <ul className="plain-list" aria-labelledby="enrolled-heading">
              {courses.map((course) => {
                const href = `/courses/${course.id}`;
                return (
                  <li key={course.id}>
                    <Link
                      href={href}
                      className="side-link"
                      aria-current={pathname === href ? "page" : undefined}
                      title={course.name}
                    >
                      <span className="side-course-dot" aria-hidden="true">
                        {initialOf(course.name)}
                      </span>
                      <span className="side-label">
                        <span className="side-course-name">{course.name}</span>
                        {course.section && (
                          <span className="side-course-section">
                            {course.section}
                          </span>
                        )}
                      </span>
                    </Link>
                  </li>
                );
              })}
              {courses.length === 0 && (
                <li className="side-empty muted">No courses yet</li>
              )}
            </ul>
            <ul className="plain-list side-bottom">
              <li>
                {/* M-08 performance dashboard (sirf website) */}
                <Link
                  href="/performance"
                  className="side-link"
                  aria-current={
                    pathname === "/performance" ? "page" : undefined
                  }
                  title="Performance"
                >
                  <span className="side-icon" aria-hidden="true">
                    <Icon name="chart" size={20} />
                  </span>
                  <span className="side-label">Performance</span>
                </Link>
              </li>
              <li>
                <Link
                  href="/settings"
                  className="side-link"
                  aria-current={pathname === "/settings" ? "page" : undefined}
                  title="Settings"
                >
                  <span className="side-icon" aria-hidden="true">
                    <Icon name="settings" size={20} />
                  </span>
                  <span className="side-label">Settings</span>
                </Link>
              </li>
              <li>
                <button
                  type="button"
                  className="side-link"
                  title="Sign out"
                  onClick={signOut}
                >
                  <span className="side-icon" aria-hidden="true">
                    <Icon name="signOut" size={20} />
                  </span>
                  <span className="side-label">Sign out</span>
                </button>
              </li>
            </ul>
          </nav>
          {drawerOpen && (
            <div
              className="app-scrim"
              aria-hidden="true"
              onClick={() => setDrawerOpen(false)}
            />
          )}
        </>
      )}

      <div id="main-content" className="app-content" tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}
