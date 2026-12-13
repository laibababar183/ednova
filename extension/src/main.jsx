import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";

// Popup ka entry point: App ko #root mein render karta hai.
createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
