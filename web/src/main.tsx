import { render } from "@solidjs/web";
import "./app.css";
import { App } from "./app";
import { start } from "./api";

start();
render(() => <App />, document.getElementById("root")!);
