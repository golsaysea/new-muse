import { createRoot } from "react-dom/client";
import { registerAllLocales } from "@content/locales/all";
import { isLocale, localeTag, setLocale } from "@shared/i18n";
import { App } from "./App";
import "./styles.css";

registerAllLocales();

// R120: main passes the saved UI language in the hash so the loading screen already uses it.
const lang = /(?:^#|&)lang=(\w+)/.exec(location.hash)?.[1];
if (isLocale(lang)) {
  setLocale(lang);
  document.documentElement.lang = localeTag(lang);
}

createRoot(document.getElementById("root")!).render(<App />);
