import { Outlet } from 'react-router-dom';
import { OemProvider, useOem } from '../lib/oem';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { Banner } from './ui';

export function Layout() {
  return (
    <OemProvider>
      <Shell />
    </OemProvider>
  );
}

function Shell() {
  // Keyed by the OEM switcher: a switch remounts the page, so it reloads its (OEM-scoped) data.
  const { version } = useOem();
  return (
    <div className="min-h-screen bg-surface">
      <Sidebar />
      <div className="pl-64 flex flex-col min-h-screen">
        <TopBar />
        <div className="pt-16">
          {/* Backup-mode banner stays hidden until the backup feature is built. */}
          <Banner visible={false} />
        </div>
        <main key={version} className="flex-1 w-full">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
