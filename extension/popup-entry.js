"use strict";

if (location.protocol === "chrome-extension:" && globalThis.chrome?.runtime?.id) {
  document.body.removeAttribute("data-standalone");
  const script = document.createElement("script");
  script.src = "popup.js";
  document.head.append(script);
}
