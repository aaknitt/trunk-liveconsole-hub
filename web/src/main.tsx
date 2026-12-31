import { render } from "preact";
import { App, LAYOUT_KEY, PRESETS_KEY } from "trunk-liveconsole";
import "trunk-liveconsole/styles.css";
import { HubHost } from "./hosts/hub.ts";

/** Move older hub-only storage keys into the shared Live Console keys once. */
function migrateStorage(): void {
  try {
    if (!localStorage.getItem(LAYOUT_KEY)) {
      const oldLayout = localStorage.getItem("liveconsole-hub-layout");
      if (oldLayout) {
        const v = JSON.parse(oldLayout) as Record<string, unknown>;
        if (typeof v.version !== "number") v.version = 1;
        if (v.activeOnly === undefined) v.activeOnly = true;
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(v));
      }
    }
    if (!localStorage.getItem(PRESETS_KEY)) {
      const oldPresets = localStorage.getItem("liveconsole-hub-presets");
      if (oldPresets) localStorage.setItem(PRESETS_KEY, oldPresets);
    }
  } catch {
    /* private browsing / bad JSON */
  }
}

migrateStorage();
render(<App host={new HubHost()} />, document.getElementById("root")!);
