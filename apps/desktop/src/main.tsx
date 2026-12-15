import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { consumeProfileQueryParam } from "./authStorage";
import "./index.css";

// F7: read ?profile= once, persist to this tab's sessionStorage, then strip it from the URL.
consumeProfileQueryParam();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
