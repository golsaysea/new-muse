import type { CrossMode, GroupMode } from "../../shared/employee";
import { CommandError } from "../commandError";
import type { PortalService } from "./service";

export class PortalIpc {
  constructor(private readonly portal: PortalService | null | undefined) {}

  static handles(name: string): boolean {
    return name.startsWith("portal.");
  }

  private mustPortal(): PortalService {
    if (!this.portal) throw new CommandError("Cổng khách hàng chưa sẵn sàng", "unavailable");
    return this.portal;
  }

  async run(name: string, a: Record<string, unknown> & { id?: string }): Promise<unknown> {
    const p = this.mustPortal();
    switch (name) {
      case "portal.getConfig":
        return p.getConfig();
      case "portal.saveConfig":
        return p.saveConfig({
          enabled: typeof a.enabled === "boolean" ? a.enabled : undefined,
          baseUrl: typeof a.baseUrl === "string" ? a.baseUrl : undefined,
          token: a.token === null || typeof a.token === "string" ? (a.token as string | null) : undefined,
          pollSeconds: typeof a.pollSeconds === "number" ? a.pollSeconds : undefined,
          autoDispatch: typeof a.autoDispatch === "boolean" ? a.autoDispatch : undefined,
          autoDeliver: typeof a.autoDeliver === "boolean" ? a.autoDeliver : undefined,
          studioName: typeof a.studioName === "string" ? a.studioName : undefined,
          serviceRoutes: a.serviceRoutes && typeof a.serviceRoutes === "object" ? (a.serviceRoutes as Record<string, string>) : undefined,
        });
      case "portal.testConnection":
        return p.testConnection({
          baseUrl: typeof a.baseUrl === "string" ? a.baseUrl : undefined,
          token: typeof a.token === "string" ? a.token : undefined,
        });
      case "portal.syncNow":
        return p.syncNow();
      case "portal.orderList":
        return p.listOrders();
      case "portal.orderDetail":
        return p.orderDetail(String(a.id));
      case "portal.dispatch":
        return p.dispatchToGroup(String(a.id), {
          groupId: String(a.groupId),
          mode: a.mode as GroupMode | undefined,
          crossMode: a.crossMode as CrossMode | undefined,
          maxRounds: typeof a.maxRounds === "number" ? a.maxRounds : undefined,
        });
      case "portal.reply":
        return p.sendReply(String(a.id), String(a.content ?? ""));
      case "portal.deliver":
        return p.deliver(String(a.id), String(a.deliveryText ?? ""));
      case "portal.removeOrder":
        p.removeOrder(String(a.id));
        return null;
    }
    throw new CommandError("Lệnh không hợp lệ", "unknown_command");
  }
}
