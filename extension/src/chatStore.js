// Har course ki chalti chat conversation ki ID (FR-007 follow-ups), takay popup band ho kar khule to baat
// cheet wapas aa jaye. Sirf IDs hain, koi message ya token nahi; user ke hisaab se, sign out par mit jati hain.
export const CHATS_KEY = "ednova_chats";

/** chrome.storage.local (tests mein fake). */
function storage() {
  return globalThis.chrome.storage.local;
}

/** Is user ka { courseId: sessionId } map; kisi aur user ka ho to khali. */
async function readMap(userId) {
  const data = await storage().get(CHATS_KEY);
  const saved = data?.[CHATS_KEY];
  return saved?.userId === userId ? saved.byCourse : {};
}

/** Course ki chalti conversation ki ID, na ho to null. */
export async function getChatSessionId(userId, courseId) {
  return (await readMap(userId))[courseId] ?? null;
}

/** Course ki conversation ID yaad rakhta hai (null do to bhool jata hai: "New chat"). */
export async function setChatSessionId(userId, courseId, sessionId) {
  const byCourse = { ...(await readMap(userId)) };
  if (sessionId) byCourse[courseId] = sessionId;
  else delete byCourse[courseId];
  await storage().set({ [CHATS_KEY]: { userId, byCourse } });
}
