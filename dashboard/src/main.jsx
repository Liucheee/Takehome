import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { IntegrityFailure } from "./components/DataQuality.jsx";
import "./styles.css";

/** Any render error blocks the dashboard (fail closed) instead of leaving a blank or half-drawn page. */
class FailClosed extends React.Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <IntegrityFailure
          error={{
            failures: [
              {
                id: "F99.render",
                description: "dashboard failed to render",
                details: { error: String(this.state.error) },
              },
            ],
          }}
        />
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <FailClosed>
      <App />
    </FailClosed>
  </React.StrictMode>,
);
