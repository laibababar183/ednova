// M-04 meeting room layout helpers (pure functions, unit-tested).

/** Participants ki tadaad ke hisaab se grid class: 1, 2, 3-4, 5-6. */
export function gridClass(count) {
  if (count <= 1) return "grid-1";
  if (count === 2) return "grid-2";
  if (count <= 4) return "grid-4";
  return "grid-6";
}

/**
 * Bade stage par kis ki shared screen: signaling ne jis participant ka screen "on" bataya ho aur jis ki
 * screen stream aa chuki ho (sirf video track dekh kar andaza nahi). Apni screen stage par nahi aati.
 */
export function findPresenter(room) {
  if (!room) return null;
  return (
    room.participants.find(
      (p) =>
        p.peer_id !== room.selfId &&
        room.peerMedia?.[p.peer_id]?.screen &&
        room.remoteScreens?.[p.peer_id],
    ) || null
  );
}

/** Naam ka pehla harf avatar ke liye (khali naam par "?"). */
export function initialOf(name) {
  const letter = String(name || "")
    .trim()
    .charAt(0);
  return letter ? letter.toUpperCase() : "?";
}
