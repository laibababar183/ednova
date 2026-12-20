/** Popup ka upar wala hissa: EDNOVA, signed-in email, Settings (FR-030) aur sign out. */
export default function Header({ user, onSignOut, onOpenSettings }) {
  return (
    <header className="header">
      <span className="brand">EDNOVA</span>
      {user && (
        <span className="header-user">
          <span className="muted" title={user.email}>
            {user.email}
          </span>
          <span className="header-actions">
            {onOpenSettings && (
              <button type="button" className="link" onClick={onOpenSettings}>
                Settings
              </button>
            )}
            <button type="button" className="link" onClick={onSignOut}>
              Sign out
            </button>
          </span>
        </span>
      )}
    </header>
  );
}
