import { WEB_URL } from "./config";
import { originOf } from "./manifest";
import { handleExternalMessage } from "./signIn";

// MV3 background service worker: EDNOVA website se aaya ek-baar wala sign-in code leta hai (FR-027, UC-02 1a).
const webOrigin = originOf(WEB_URL);

/** Chrome listener: async kaam ke baad sendResponse; `true` wapas karna zaroori hai takay channel khula rahe. */
export function onExternalMessage(message, sender, sendResponse) {
  handleExternalMessage(message, sender, { webOrigin }).then(sendResponse);
  return true;
}

globalThis.chrome.runtime.onMessageExternal.addListener(onExternalMessage);
