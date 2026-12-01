import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { useAuth } from './auth';

export type OemStatus = 'DRAFT' | 'ACTIVE' | 'SUSPENDED';
export type OemOption = { id: string; publicId: string; name: string; code: string; invoiceClientCode: string; status: OemStatus; hasLogo: boolean; updatedAt: string };

type OemContextValue = {
  /** OEMs this user may see. */
  oems: OemOption[];
  /** The OEM picked in the top bar (null = All OEMs). The API applies it to every list, dashboard and report. */
  selected: string | null;
  selectedOem: OemOption | null;
  setSelected: (id: string | null) => Promise<void>;
  /** Changes on every switch; the layout keys the page with it so every page reloads its data. */
  version: number;
  oemName: (id: string | null | undefined) => string;
};

const Ctx = createContext<OemContextValue>({ oems: [], selected: null, selectedOem: null, setSelected: async () => undefined, version: 0, oemName: () => '' });

export function OemProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [oems, setOems] = useState<OemOption[]>([]);
  const [selected, setSel] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!user) return;
    Promise.all([api<{ items: OemOption[] }>('/oems'), api<{ selected: string | null }>('/me/oem')])
      .then(([o, me]) => {
        setOems(o.items);
        setSel(me.selected);
      })
      .catch(() => undefined);
  }, [user]);

  const setSelected = useCallback(async (id: string | null) => {
    await api('/me/oem', { method: 'PUT', body: JSON.stringify({ oemId: id }) });
    setSel(id);
    setVersion((v) => v + 1);
  }, []);

  const oemName = useCallback((id: string | null | undefined) => oems.find((o) => o.id === id)?.name ?? '', [oems]);
  return <Ctx.Provider value={{ oems, selected, selectedOem: oems.find((o) => o.id === selected) ?? null, setSelected, version, oemName }}>{children}</Ctx.Provider>;
}

export const useOem = () => useContext(Ctx);

/** Logo (or a generic icon) for an OEM, sized for lists and headers. */
export function OemBadge({ oem, size = 20 }: { oem: { id: string; name: string; hasLogo?: boolean; updatedAt?: string } | null | undefined; size?: number }) {
  if (!oem) return null;
  return (
    <span className="inline-flex items-center gap-1.5 font-label-ui text-label-ui text-on-surface whitespace-nowrap">
      {oem.hasLogo ? (
        <img src={`/api/v1/oems/${oem.id}/logo${oem.updatedAt ? `?v=${encodeURIComponent(oem.updatedAt)}` : ''}`} alt="" style={{ width: size, height: size }} className="rounded object-contain bg-white" />
      ) : (
        <span className="material-symbols-outlined text-secondary" style={{ fontSize: size }} aria-hidden>
          factory
        </span>
      )}
      {oem.name}
    </span>
  );
}
