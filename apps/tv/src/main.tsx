import { render } from "preact";
import { App } from "./app.tsx";
import { installAppKeys } from "./native.ts";
import "./style.css";
import "./fonts.css";

installAppKeys();
render(<App />, document.getElementById("app")!);
