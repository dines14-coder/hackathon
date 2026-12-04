import { Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { AcceptInvite } from "./pages/AcceptInvite";
import { Alerts } from "./pages/Alerts";
import { Audit } from "./pages/Audit";
import { Dashboard } from "./pages/Dashboard";
import { Dependencies } from "./pages/Dependencies";
import { Environments } from "./pages/Environments";
import { ExecutionDetail } from "./pages/ExecutionDetail";
import { ForgotPassword } from "./pages/ForgotPassword";
import { Integrations } from "./pages/Integrations";
import { Incidents } from "./pages/Incidents";
import { IncidentDetail } from "./pages/IncidentDetail";
import { Login } from "./pages/Login";
import { Logs } from "./pages/Logs";
import { Monitoring } from "./pages/Monitoring";
import { NotFound } from "./pages/NotFound";
import { PipelineDetail } from "./pages/PipelineDetail";
import { PipelineRuns } from "./pages/PipelineRuns";
import { Pipelines } from "./pages/Pipelines";
import { ProjectDetail } from "./pages/ProjectDetail";
import { Projects } from "./pages/Projects";
import { Register } from "./pages/Register";
import { ResetPassword } from "./pages/ResetPassword";
import { SecurityFindingDetail } from "./pages/SecurityFindingDetail";
import { SecurityFindings } from "./pages/SecurityFindings";
import { SecurityOverview } from "./pages/SecurityOverview";
import { SecurityScanDetail } from "./pages/SecurityScanDetail";
import { SecurityScans } from "./pages/SecurityScans";
import { Settings } from "./pages/Settings";
import { UnavailablePage, UNAVAILABLE_FEATURES } from "./pages/UnavailablePage";
import { Users } from "./pages/Users";

export default function App() {
  return (
    <Routes>
      {/* Public auth flow */}
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/accept-invite" element={<AcceptInvite />} />

      {/* Authenticated application */}
      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
          <Route path="/environments" element={<Environments />} />
          <Route path="/integrations" element={<Integrations />} />
          <Route path="/monitoring" element={<Monitoring />} />
          <Route path="/logs" element={<Logs />} />
          <Route path="/incidents" element={<Incidents />} />
          <Route path="/incidents/:incidentId" element={<IncidentDetail />} />
          <Route path="/alerts" element={<Alerts />} />
          <Route path="/dependencies" element={<Dependencies />} />
          <Route path="/pipelines" element={<Pipelines />} />
          <Route path="/pipelines/:pipelineId" element={<PipelineDetail />} />
          <Route path="/pipelines/:pipelineId/runs" element={<PipelineRuns />} />
          <Route path="/executions/:executionId" element={<ExecutionDetail />} />
          <Route path="/security" element={<SecurityOverview />} />
          <Route path="/security/findings" element={<SecurityFindings />} />
          <Route path="/security/findings/:findingId" element={<SecurityFindingDetail />} />
          <Route path="/security/scans" element={<SecurityScans />} />
          <Route path="/security/scans/:scanId" element={<SecurityScanDetail />} />
          <Route path="/users" element={<Users />} />
          <Route path="/audit" element={<Audit />} />
          <Route path="/settings" element={<Settings />} />
          {UNAVAILABLE_FEATURES.map((f) => (
            <Route
              key={f.path}
              path={f.path}
              element={<UnavailablePage feature={f} />}
            />
          ))}
        </Route>
      </Route>

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
