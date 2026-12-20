import { render } from "@solidjs/web";
import "./app.css";
import { App } from "./app";
import { start } from "./api";
import { Router } from "./router";

start();
render(
  () => <Router>{(props) => <App>{props.children}</App>}</Router>,
  document.getElementById("root")!,
);
