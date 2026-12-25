// M-04 meeting room layout helpers (pure functions, unit-tested).

/** Participants ki tadaad ke hisaab se grid class: 1, 2, 3-4, 5-6. */
export function gridClass(count) {
  if (count <= 1) return "grid-1";
  if (count === 2) return "grid-2";
  if (count <= 4) return "grid-4";
  return "grid-6";
}

/**
 * Saari chalti screen shares (FR-015), shuru hone ke waqt ki tarteeb se (purani pehle, nayi aakhir mein).
 * Apni share bhi shamil. Doosre ki share tab hi jab signaling ne us ka screen "on" bataya ho aur us ki
 * screen stream aa chuki ho (sirf video track dekh kar andaza nahi).
 * Har share: { key, self, peerId, name, stream, startedAt }.
 */
export function activeShares(room) {
  if (!room) return [];
  const shares = [];
  if (room.sharing && room.screenStream) {
    shares.push({
      key: "self",
      self: true,
      peerId: room.selfId,
      name: room.self?.name || "You",
      stream: room.screenStream,
      startedAt: room.screenStartedAt ?? 0,
    });
  }
  for (const p of room.participants) {
    if (p.peer_id === room.selfId) continue;
    const media = room.peerMedia?.[p.peer_id];
    const stream = room.remoteScreens?.[p.peer_id];
    if (media?.screen && stream) {
      shares.push({
        key: p.peer_id,
        self: false,
        peerId: p.peer_id,
        name: p.name,
        stream,
        startedAt: media.screenStartedAt ?? 0,
      });
    }
  }
  return shares.sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * Bade stage par kaun si share: sab se nayi (sab ki screen par, share karne wale ki bhi). Agar maine kisi
 * chhoti share par click kiya (`pin` = { key, since }, sirf meri screen par) to wo, jab tak us ke baad koi
 * nayi share shuru na ho. Pinned share band ho jaye to phir sab se nayi. Koi share na ho to null (grid).
 */
export function pickStage(shares, pin) {
  if (!shares.length) return null;
  const latest = shares[shares.length - 1];
  if (pin) {
    const pinned = shares.find((s) => s.key === pin.key);
    if (pinned && latest.startedAt <= pin.since) return pinned;
  }
  return latest;
}

/** Click par pin (sirf local): us waqt ki sab se nayi share ka waqt yaad, takay nayi share pin tod de. */
export function pinFor(shares, key) {
  return { key, since: Math.max(0, ...shares.map((s) => s.startedAt)) };
}

/** Naam ka pehla harf avatar ke liye (khali naam par "?"). */
export function initialOf(name) {
  const letter = String(name || "")
    .trim()
    .charAt(0);
  return letter ? letter.toUpperCase() : "?";
}
