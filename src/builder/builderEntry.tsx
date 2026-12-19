import React from "react";
import ReactDOM from "react-dom/client";

import { BuilderApp } from "./app/BuilderApp";
import "./app/builder.css";
import "./app/panes.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BuilderApp />
  </React.StrictMode>,
);
