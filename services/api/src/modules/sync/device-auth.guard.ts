import { CanActivate, ExecutionContext, Injectable, createParamDecorator } from "@nestjs/common";
import type { Request } from "express";
import { SyncService, type DeviceContext } from "./sync.service";

type DeviceRequest = Request & { syncDevice?: DeviceContext };

// Desktop sync routes authenticate with the device token issued at link
// time ("Authorization: Device <token>"), not a user's sign-in, and must
// be on the same database version as this server ("X-Sync-Schema").
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly sync: SyncService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<DeviceRequest>();
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Device ") ? header.slice(7).trim() : undefined;
    req.syncDevice = await this.sync.authenticate(token);
    await this.sync.assertSameSchema(req.headers["x-sync-schema"] as string | undefined);
    return true;
  }
}

export const CurrentDevice = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): DeviceContext => ctx.switchToHttp().getRequest<DeviceRequest>().syncDevice!,
);
