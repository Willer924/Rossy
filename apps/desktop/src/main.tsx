import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { consumeProfileQueryParam, hydrateKeychainTokens } from "./authStorage";
import "./index.css";

// F7: read ?profile= once, persist to this tab's sessionStorage, then strip it from the URL.
consumeProfileQueryParam();

// F12: hydrate Keychain-backed session tokens before rendering so first fetch has real Bearer auth.
void hydrateKeychainTokens().finally(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
