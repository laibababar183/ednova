import { WEB_URL } from "./config";

/** EDNOVA website ka koi page naye tab mein kholta hai (Google connect/reconnect sirf website par: CON-03). */
export function openWebsite(path) {
  globalThis.chrome.tabs.create({ url: `${WEB_URL}${path}` });
}
