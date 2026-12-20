// Extension ki public settings (VITE_ values bundle mein jati hain, is liye koi secret nahi: BR-01, CON-04).
// Backend ka base URL: extension sirf isi REST API se baat karta hai (CON-04).
export const API_URL = import.meta.env.VITE_API_URL || "http://localhost:8000";
// EDNOVA website: sign in yahin hota hai (CON-03, UC-02 1a) aur sirf yahi origin extension ko code bhej sakta hai.
export const WEB_URL = import.meta.env.VITE_WEB_URL || "http://localhost:3000";
