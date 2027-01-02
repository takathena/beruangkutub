import { useEffect } from "react";
import { Toaster } from "sonner";
import { AppProvider, useApp, type NavView } from "@/lib/store";
import { useViewportMode } from "@/hooks/useViewportMode";
import { AppShell } from "@/layouts/Shells";
import { LoginPage } from "@/pages/LoginPage";
import { DashboardView } from "@/pages/DashboardView";
import { BatteryPage } from "@/pages/BatteryPage";
import { DevicesPage } from "@/pages/DevicesPage";
import { AlertsPage } from "@/pages/AlertsPage";
import { ReportsPage } from "@/pages/ReportsPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { AdminPage } from "@/pages/AdminPage";

const VALID_VIEWS: NavView[] = [
  "dashboard",
  "battery",
  "devices",
  "alerts",
  "reports",
  "settings",
  "admin",
];

function InnerApp() {
  const { session, authChecked, view, setView } = useApp();
  const viewport = useViewportMode();

  // Sync URL hash -> state only on initial load & browser hashchange
  useEffect(() => {
    const syncFromHash = () => {
      const h = window.location.hash.replace(/^#\/?/, "") as NavView;
      // Hash lama #progress (menu yang dipindah ke section Laporan) dialihkan ke #reports.
      if (h === ("progress" as NavView)) {
        setView("reports");
        return;
      }
      if (VALID_VIEWS.includes(h)) {
        setView(h);
      }
    };
    syncFromHash();
    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, [setView]);

  // Keep URL hash synced to selected view
  useEffect(() => {
    if (window.location.hash !== `#${view}`) {
      window.history.replaceState(null, "", `#${view}`);
    }
    window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
  }, [view]);

  if (!authChecked) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[var(--background)] text-[var(--muted-foreground)] text-[13px]">
        Memuat BeruangKutub...
      </div>
    );
  }

  if (!session) {
    return <LoginPage />;
  }

  const renderPage = () => {
    switch (view) {
      case "dashboard":
        return <DashboardView viewport={viewport} />;
      case "battery":
        return <BatteryPage />;
      case "devices":
        return <DevicesPage viewport={viewport} />;
      case "alerts":
        return <AlertsPage />;
      case "reports":
        return <ReportsPage />;
      case "settings":
        return <SettingsPage viewport={viewport} />;
      case "admin":
        return session.role === "admin" ? <AdminPage viewport={viewport} /> : <DashboardView viewport={viewport} />;
    }
  };

  return <AppShell viewport={viewport}>{renderPage()}</AppShell>;
}

export function App() {
  return (
    <AppProvider>
      <InnerApp />
      <Toaster richColors position="top-right" />
    </AppProvider>
  );
}

export default App;
