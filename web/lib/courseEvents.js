// Hide class (user-approved addition): jab kisi page par class hide/unhide ho to app shell ka sidebar
// apni course list dobara laaye. Sirf isi tab ke andar ka event hai; koi data saath nahi jata.
export const COURSES_CHANGED = "ednova:courses-changed";

/** Batata hai ke user ki course list badal gayi (sidebar sun kar dobara load karta hai). */
export function notifyCoursesChanged(target = window) {
  target.dispatchEvent(new Event(COURSES_CHANGED));
}
