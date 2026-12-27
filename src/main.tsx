// Precisa ser o primeiro import: marca o início do JS para o cold start (apm).
import "./lib/apmInicio";
import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { ErrorBoundary } from "@/components/layout/ErroAplicacao";
import { criarQueryClient } from "@/lib/queryClient";
import { aplicarZoomSalvo } from "@/hooks/useZoom";
import { comecarOcultoAteLer } from "@/lib/privacidade";
import "./styles/theme.css";
import "./styles/print.css";

const queryClient = criarQueryClient();

aplicarZoomSalvo();
comecarOcultoAteLer();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
