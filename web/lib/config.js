// Backend ka base URL (CI-01). Sirf public setting hai, koi secret nahi (BR-01).
export const API_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
