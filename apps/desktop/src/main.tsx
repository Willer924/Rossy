import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { consumeProfileQueryParam, hydrateKeychainTokens, loadDeviceSettings } from "./authStorage";
import { LocaleProvider } from "./i18n";
import { applyThemeMode } from "./utils/theme";
import "./index.css";

// Apply persisted appearance before first render so dark mode never flashes white.
applyThemeMode(loadDeviceSettings().themeMode ?? "light");

// F7: read ?profile= once, persist to this tab's sessionStorage, then strip it from the URL.
consumeProfileQueryParam();

// F12: hydrate Keychain-backed session tokens before rendering so first fetch has real Bearer auth.
void hydrateKeychainTokens().finally(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <LocaleProvider>
        <App />
      </LocaleProvider>
    </StrictMode>,
  );
});
