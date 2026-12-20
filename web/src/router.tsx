// One route per tab. The server answers index.html for any path that is not
// an asset, so a reload or a pasted link lands on its tab.
import { createRouter, useNavigate } from "@solidjs/router";
import { Services } from "./services";
import { Hosts } from "./hosts";
import { Secrets } from "./secrets";

function ToServices() {
  useNavigate()("/services", { replace: true });
  return null;
}

export const Router = createRouter({
  routes: [
    { path: "/services", component: Services },
    { path: "/hosts", component: Hosts },
    { path: "/secrets", component: Secrets },
    { path: "*", component: ToServices },
  ],
});
