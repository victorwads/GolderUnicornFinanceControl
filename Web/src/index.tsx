import "dotenv"
import { StrictMode } from "react";
import { ThemeProvider } from "next-themes";
import ReactDOM from "react-dom/client";

import "./index.css";
import './visual/shared.css';
import TranslationProvider from "./i18n";

import { Toaster } from "@components/ui/toaster";
import WriteRejectionNotice from "@features/write-rejections/WriteRejectionNotice";
import { Toaster as Sonner } from "@components/ui/sonner";
import { TooltipProvider } from "@components/ui/tooltip";
import { DensityProvider } from "@contexts/DensityContext";
import { ThemeColorProvider } from "@contexts/ThemeColorContext";

import { AppUpdatesProvider } from "@componentsDeprecated/AppUpdatesProvider";
import { VarsProvider } from "@componentsDeprecated/Vars";

import "./global";
import "./data/firebase/google-services";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <TranslationProvider>
      <AppUpdatesProvider>
        <VarsProvider>
          {/* next-themes renders a script meant for server pages; as a data block React 19 does not warn about it */}
          <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} scriptProps={{ type: "application/json" }}>
            <ThemeColorProvider>
              <DensityProvider>
                <TooltipProvider>
                  <Toaster />
                  <Sonner />
                  <WriteRejectionNotice />
                  <App />
                </TooltipProvider>
              </DensityProvider>
            </ThemeColorProvider>
          </ThemeProvider>
        </VarsProvider>
      </AppUpdatesProvider>
    </TranslationProvider>
  </StrictMode>
);

declare global {
  interface String {
    cap(): string;
  }
}

String.prototype.cap = function (this: string) {
  return this.charAt(0).toUpperCase()
  + this.slice(1)
}
