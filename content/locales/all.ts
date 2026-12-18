import { registerLocale } from "../i18n";
import ja from "./ja";
import zh from "./zh";

// Registers every dictionary at once: the desktop app (offline bundle) and the tests import this file.
export function registerAllLocales(): void {
  registerLocale("zh", zh);
  registerLocale("ja", ja);
}
// Tests import this module for its registration side effect.
registerAllLocales();
