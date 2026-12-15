import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/global.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Root element #root was not found");
}

// Deliberately not wrapped in StrictMode: its development-only double effect
// would immediately issue a second feed request, which is rude to a rate-limited
// public API. The feed hook already handles abort/cleanup carefully.
createRoot(container).render(<App />);
