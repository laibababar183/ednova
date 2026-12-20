/** API error ka message aur "Try again" button (FR-027: API errors are recoverable, NFR-11). */
export default function ErrorNotice({ message, onRetry }) {
  return (
    <div className="notice error" role="alert">
      <p>{message}</p>
      {onRetry && (
        <button type="button" className="secondary" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
