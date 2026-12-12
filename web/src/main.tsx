import { createRoot } from "react-dom/client";
import "./fonts/fonts.css";
import "@xterm/xterm/css/xterm.css";
import "./ui/tokens.css";
import "./ui/ui.css";
import "./ui/forms.css";
import "./ui/states.css";
import "./ui/toast.css";
import "./styles.css";
import "./ui/squircle.css";
import { App } from "./App";
import { ContextMenus } from "./context-menu";
import { initCodeStyle } from "./code-style";
import { guardDrops } from "./files";
import { Toasts } from "./ui";

guardDrops();
initCodeStyle();
const root = createRoot(document.getElementById("root")!);
// The design kit's reference page (#109); dev builds only.
if (import.meta.env.DEV && location.pathname === "/kit") {
  void import("./ui/kit-page").then(({ KitPage }) => root.render(<KitPage />));
} else {
  root.render(<><ContextMenus /><App /><Toasts /></>);
}
