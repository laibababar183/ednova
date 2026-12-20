import { createContext, useContext } from "react";

// Signed-in popup ka context: user, signOut aur handleError (401 par sign-in screen, warna message).
export const SessionContext = createContext(null);

/** Popup ke andar ke components session aur error handling yahan se lete hain. */
export function useSession() {
  const value = useContext(SessionContext);
  if (!value)
    throw new Error("useSession must be used inside the signed-in popup");
  return value;
}
