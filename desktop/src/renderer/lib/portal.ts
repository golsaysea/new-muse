import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientOrder, ClientOrderDetail, PortalConfig } from "@shared/portal/types";
import { ApiError, call } from "./api";
import { onEntity, useUi } from "./store";

const EMPTY_ORDERS: ClientOrder[] = [];
const DEFAULT_CFG: PortalConfig = {
  enabled: false,
  baseUrl: "",
  hasToken: false,
  pollSeconds: 20,
  autoDispatch: false,
  autoDeliver: false,
  studioName: "New-muse Studio",
  serviceRoutes: {},
  lastSyncAt: null,
  lastError: null,
};

export function usePortalConfig(): PortalConfig {
  return useUi((s) => s.snap?.portalConfig ?? DEFAULT_CFG);
}

export function usePortalOrders(): ClientOrder[] {
  return useUi((s) => s.snap?.portalOrders ?? EMPTY_ORDERS);
}

export function useClientOrderDetail(id: string | null) {
  const [detail, setDetail] = useState<ClientOrderDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const req = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const curId = useRef<string | null>(id);
  curId.current = id;

  const load = useCallback(async () => {
    if (!id) return;
    const n = ++req.current;
    try {
      const d = await call<ClientOrderDetail>("portal.orderDetail", { id }, { quiet: true });
      if (n !== req.current) return;
      setDetail(d);
      setError(null);
    } catch (e) {
      if (n !== req.current) return;
      if (e instanceof ApiError && e.code === "not_found") setDetail(null);
      else setError((e as Error).message);
    } finally {
      if (n === req.current) setLoading(false);
    }
  }, [id]);

  const soon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(), 100);
  }, [load]);

  useEffect(() => {
    setDetail(null);
    setError(null);
    setLoading(!!id);
    void load();
    return () => {
      req.current++;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [id, load]);

  useEffect(
    () =>
      onEntity((type, payload) => {
        const oid = curId.current;
        if (!oid) return;
        if (type === "portal.order" && (payload as ClientOrder).id === oid) soon();
        else if (type === "portal.order.deleted" && (payload as { id: string }).id === oid) setDetail(null);
      }),
    [soon],
  );

  return { detail, loading, error, reload: () => void load() };
}
