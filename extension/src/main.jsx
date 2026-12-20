import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./popup.css";

// Popup ka entry point: App ko #root mein render karta hai.
createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
