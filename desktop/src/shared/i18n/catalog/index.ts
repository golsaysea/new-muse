import type { Catalog } from "../index";
import api from "./api";
import employee from "./employee";
import main from "./main";
import shared from "./shared";
import staffUi from "./staffUi";
import ui from "./ui";
import updates from "./updates";
import workflow from "./workflow";
import apiZh from "./zh/api";
import employeeZh from "./zh/employee";
import mainZh from "./zh/main";
import sharedZh from "./zh/shared";
import staffUiZh from "./zh/staffUi";
import uiZh from "./zh/ui";
import updatesZh from "./zh/updates";
import workflowZh from "./zh/workflow";

// English and Simplified Chinese translations, split by where the text lives (renderer, main process, shared rules,
// agent API). A key may appear in more than one part only with the same translation (checked by test/i18n-catalog.test.ts).
export const CATALOG_PARTS: Record<string, Catalog> = { shared, main, api, ui, updates, employee, staffUi, workflow };
export const CATALOG: Catalog = Object.assign(Object.create(null) as Catalog, shared, main, api, ui, updates, employee, staffUi, workflow);
export const CATALOG_ZH_PARTS: Record<string, Catalog> = {
  shared: sharedZh,
  main: mainZh,
  api: apiZh,
  ui: uiZh,
  updates: updatesZh,
  employee: employeeZh,
  staffUi: staffUiZh,
  workflow: workflowZh,
};
export const CATALOG_ZH: Catalog = Object.assign(
  Object.create(null) as Catalog,
  sharedZh,
  mainZh,
  apiZh,
  uiZh,
  updatesZh,
  employeeZh,
  staffUiZh,
  workflowZh,
);
