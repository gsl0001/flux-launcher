import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { RefreshProvider } from "./lib/RefreshProvider";
import "./index.css";

// The provider sits above App so App itself can read the show signal (it uses
// it to reset the view), not just the panels below it.
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RefreshProvider>
      <App />
    </RefreshProvider>
  </React.StrictMode>,
);
