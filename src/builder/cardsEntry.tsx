import React from "react";
import ReactDOM from "react-dom/client";

import "../index.css";
import { builderTheme, listenForTheme } from "./bridge";
import { installFakeBackend } from "./fakeBackend";
import { installFrameSelect } from "./frameSelect";

installFakeBackend({ theme: "user:builder", userThemes: [builderTheme("")], asTauri: true });
listenForTheme();
document.documentElement.dataset.fluxWindow = "widget";
installFrameSelect("widget");

void import("./CardBoard").then(({ CardBoard }) =>
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <CardBoard />
    </React.StrictMode>,
  ),
);
