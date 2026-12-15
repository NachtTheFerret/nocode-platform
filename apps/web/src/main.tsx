import "./styles.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { showLanguage } from "#src/i18n/i18n";
import { getPreferences } from "#src/lib/preferences";
import { createQueryClient } from "#src/query-client";
import { createAppRouter } from "#src/router";

// Before the first render: the page is never drawn in one language, then in another. Should the
// texts not load, it shows in English.
await showLanguage(getPreferences().language).catch(() => {});

const queryClient = createQueryClient();
const router = createAppRouter();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
