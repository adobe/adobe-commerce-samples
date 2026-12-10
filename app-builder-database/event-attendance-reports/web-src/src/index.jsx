/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
import { createRoot } from "react-dom/client";
import { init } from "@adobe/exc-app";
import AttendanceApp from "./components/attendance-app";

const SHELL_HOST_PATTERN =
  /^(exc-unifiedcontent\.)?experience(-qa|-stage|-cdn|-cdn-stage)?\.adobe\.(com|net)$/;
const root = createRoot(document.getElementById("root"));
root.render(<AttendanceApp context={{}} />);

async function initializeShell() {
  if (window.parent === window) {
    throw new Error("Open this app through Experience Cloud.");
  }
  // Load the Experience Cloud integration from an approved Shell host.
  const loaderSource = new URLSearchParams(window.location.search).get("_mr");
  if (!loaderSource) {
    throw new Error("Open this deployed app through Experience Cloud.");
  }
  const loaderUrl = new URL(loaderSource);
  if (
    loaderUrl.protocol !== "https:" ||
    !SHELL_HOST_PATTERN.test(loaderUrl.hostname) ||
    !loaderUrl.pathname.endsWith(".js")
  ) {
    throw new Error("Untrusted Experience Cloud runtime loader.");
  }
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = loaderUrl.href;
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
  init((runtime) => {
    let context = {};
    const renderApp = ({ imsOrg, imsToken, locale }) => {
      context = {
        org: imsOrg ?? context.org,
        token: imsToken ?? context.token,
        locale: locale ?? context.locale,
      };
      root.render(<AttendanceApp key={context.org} context={context} />);
    };
    runtime.on("ready", (payload) => {
      renderApp(payload);
      runtime.done();
    });
    // Update the app when Experience Cloud refreshes the sign-in context.
    runtime.on("configuration", renderApp);
    runtime.title = "Event Attendance Learning Lab";
  });
}

initializeShell().catch(() => {
  root.render(
    <AttendanceApp
      context={{
        error:
          "Could not connect. Launch the deployed app through Experience Cloud.",
      }}
    />,
  );
});
