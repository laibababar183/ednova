/** Popup ka upar wala hissa: EDNOVA, signed-in email aur sign out. */
export default function Header({ user, onSignOut }) {
  return (
    <header className="header">
      <span className="brand">EDNOVA</span>
      {user && (
        <span className="header-user">
          <span className="muted" title={user.email}>
            {user.email}
          </span>
          <button type="button" className="link" onClick={onSignOut}>
            Sign out
          </button>
        </span>
      )}
    </header>
  );
}
