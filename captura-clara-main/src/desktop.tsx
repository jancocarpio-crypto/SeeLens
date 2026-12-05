import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { getRouter } from "./router";
import "./styles.css";

document.documentElement.classList.add("electron-desktop");

createRoot(document.getElementById("root")!).render(
  <RouterProvider router={getRouter({ hashHistory: true })} />,
);
