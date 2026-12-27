import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "@fontsource-variable/plus-jakarta-sans";
import "./design/tokens.css";
import "./design/ui.css";
import "./popup.css";

// Popup ka entry point: App ko #root mein render karta hai.
createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
