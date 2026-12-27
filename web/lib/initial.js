/** Naam ka pehla harf avatar aur course tile ke liye (khali naam par "?"). */
export function initialOf(name) {
  const letter = String(name || "")
    .trim()
    .charAt(0);
  return letter ? letter.toUpperCase() : "?";
}
