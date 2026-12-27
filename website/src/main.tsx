import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./demo-app.css";
import "./website.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
