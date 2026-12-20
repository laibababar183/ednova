// Popup ke chhote formatting helpers (sirf dikhane ke liye; koi analytics nahi, CON-04).

// Course ke sync status ke labels (FR-012, SRS Figure 4.6 states), website jaisa
export const SYNC_LABELS = {
  pending: "Waiting for first sync",
  syncing: "Updating course content…",
  success: "Up to date",
  failed: "Last update failed",
};

/** "5 min ago" jaisa chhota waqt; 7 din se purana ho to local date. */
export function formatRelative(value, now = Date.now()) {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "";
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? "1 day ago" : `${days} days ago`;
  return new Date(time).toLocaleDateString();
}

/** "1 indexed material" / "12 indexed materials". */
export function materialLabel(count) {
  return count === 1 ? "1 indexed material" : `${count} indexed materials`;
}
