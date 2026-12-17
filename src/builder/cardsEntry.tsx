import React from "react";
import ReactDOM from "react-dom/client";

import "../index.css";
import { installFakeBackend } from "./fakeBackend";

installFakeBackend({ theme: "user:builder", userThemes: [], asTauri: true });
document.documentElement.dataset.fluxWindow = "widget";

void import("./CardBoard").then(({ CardBoard }) =>
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <CardBoard />
    </React.StrictMode>,
  ),
);
