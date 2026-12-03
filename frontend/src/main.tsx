/**
 * IQ Connect by JMAN Group. The addresses below are the ones the server's sign-in
 * redirects use, so a person always lands back on the screen they left.
 *
 * A connection's setup lives under /connection/<id>/...: its warehouse part at
 * /connection/<id>/warehouse/<platform>/..., its semantic-model part at
 * /connection/<id>/semantic-model/fabric/... (`:part` in the routes below).
 */
import "./index.css";

import { MotionConfig } from "motion/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";

import { AppShell, SessionProvider } from "@/components/layout";
import { MicrosoftSetup } from "@/pages/Admin";
import { ConnectionPage, DoneStep, InstructionsStep, NewConnection } from "@/pages/Connection";
import { MyConnections } from "@/pages/Connections";
import { Connect, DevSignIn, ErrorPage, Landing } from "@/pages/Entry";
import { SettingsPage } from "@/pages/Settings";
import { SignInStep } from "@/pages/SignIn";
import { Platforms, ResourceStep, WorkspacePicker } from "@/pages/Setup";

function App() {
  return (
    <SessionProvider>
      <Routes>
        <Route path="/setup" element={<Landing />} />
        <Route path="/error" element={<ErrorPage />} />
        <Route path="/auth/dev-login" element={<DevSignIn />} />
        {/* Signed in: the sidebar (My connections, Add a new connection, Settings) and a page. */}
        <Route element={<AppShell />}>
          <Route path="/connect" element={<Connect />} />
          <Route path="/app" element={<MyConnections />} />
          <Route path="/app/settings" element={<SettingsPage />} />
          <Route path="/app/setup/microsoft" element={<MicrosoftSetup />} />
          <Route path="/connection/new" element={<NewConnection />} />
          <Route path="/connection/:id/setup" element={<ConnectionPage />} />
          <Route path="/connection/:id/instructions" element={<InstructionsStep />} />
          <Route path="/connection/:id/done" element={<DoneStep />} />
          <Route path="/connection/:id/warehouse" element={<Platforms />} />
          <Route path="/connection/:id/:part/:platform" element={<WorkspacePicker />} />
          <Route path="/connection/:id/:part/:platform/auth" element={<SignInStep />} />
          <Route path="/connection/:id/:part/:platform/ws/:workspace" element={<ResourceStep />} />
        </Route>
        {/* Home is My connections; signed out, the app shell sends people to /setup to sign in. */}
        <Route path="*" element={<Navigate replace to="/app" />} />
      </Routes>
    </SessionProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Every animation follows the person's "reduce motion" setting. */}
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </MotionConfig>
  </StrictMode>,
);
