/** Session na ho ya expire ho gaya ho: website par sign in ka button (CON-03, UC-02 1a, FT-12). */
export default function SignedOut({ notice, onSignIn }) {
  return (
    <section className="stack center">
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <p>
        Sign in on the EDNOVA website to use the extension. Your Google account
        stays connected only on the website.
      </p>
      <button type="button" onClick={onSignIn}>
        Sign in with EDNOVA
      </button>
    </section>
  );
}
