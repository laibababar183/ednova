/**
 * Popup ka upar wala hissa. Pehli line: EDNOVA aur actions (Settings FR-030, Sign out), jo kabhi nahi toot-te.
 * Doosri chhoti line: signed-in email; lambi ho to "…" ke saath kat-ti hai, poori email hover par (title).
 */
export default function Header({ user, onSignOut, onOpenSettings }) {
  return (
    <header className="header">
      <div className="header-top">
        <span className="brand">EDNOVA</span>
        {user && (
          <nav className="header-actions" aria-label="Account">
            {onOpenSettings && (
              <>
                <button type="button" className="link" onClick={onOpenSettings}>
                  Settings
                </button>
                <span className="header-sep" aria-hidden="true">
                  ·
                </span>
              </>
            )}
            <button type="button" className="link" onClick={onSignOut}>
              Sign out
            </button>
          </nav>
        )}
      </div>
      {user && (
        <p className="header-email muted" title={user.email}>
          {user.email}
        </p>
      )}
    </header>
  );
}
