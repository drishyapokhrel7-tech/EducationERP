import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { GENERAL_UPLOAD_OPTIONS } from "../../common/upload-limits";
import { StorageService } from "../storage/storage.service";
import { Throttle } from "@nestjs/throttler";
import { JwtAuthGuard } from "../../common/auth/jwt-auth.guard";
import { PermissionsGuard } from "../../common/auth/permissions.guard";
import { RequirePermissions } from "../../common/auth/permissions.decorator";
import { CurrentUser } from "../../common/auth/current-user.decorator";
import { JwtPayload } from "../../common/auth/jwt-payload";
import { CurrentDevice, DeviceAuthGuard } from "./device-auth.guard";
import { SyncService, type DeviceContext, type PushedChange } from "./sync.service";

// Linking and managing desktops: an admin's own sign-in. A linked desktop
// holds a copy of the whole organization, so this needs the same
// permission as changing the organization itself.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("sync/devices")
export class SyncDevicesController {
  constructor(private readonly sync: SyncService) {}

  @Post()
  @RequirePermissions("organization:update")
  link(@CurrentUser() user: JwtPayload, @Body() body: { name?: string; platform?: string }) {
    return this.sync.linkDevice(user.organizationId, user.sub, {
      name: String(body?.name ?? "Desktop"),
      platform: body?.platform ? String(body.platform) : undefined,
    });
  }

  @Get()
  @RequirePermissions("organization:update")
  list(@CurrentUser() user: JwtPayload) {
    return this.sync.listDevices(user.organizationId);
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermissions("organization:update")
  async revoke(@CurrentUser() user: JwtPayload, @Param("id") id: string) {
    await this.sync.revokeDevice(user.organizationId, id);
  }
}

// The device's own traffic. Desktops poll every few seconds, so these sit
// above the global per-IP limit.
@UseGuards(DeviceAuthGuard)
@Throttle({ default: { limit: 600, ttl: 60_000 } })
@Controller("sync")
export class SyncController {
  constructor(
    private readonly sync: SyncService,
    private readonly storage: StorageService,
  ) {}

  // Files referenced by synced rows. A desktop stores uploads on the PC
  // ("/api/uploads/..."); before pushing a row that points at one, it
  // uploads the file here and sends the row with the returned URL. When
  // pulling, it downloads files whose URLs start with one of `prefixes`.
  @Get("files/config")
  fileConfig() {
    return { prefixes: this.storage.publicUrlPrefixes() };
  }

  @Post("files")
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage(), ...GENERAL_UPLOAD_OPTIONS }))
  async uploadFile(@CurrentDevice() device: DeviceContext, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("No file");
    const stored = await this.storage.upload(device.organizationId, {
      buffer: file.buffer,
      originalName: file.originalname,
      mimetype: file.mimetype,
    });
    return { url: stored.url };
  }

  @Get("snapshot")
  plan(@CurrentDevice() device: DeviceContext) {
    return this.sync.snapshotPlan(device);
  }

  @Get("snapshot/:table")
  page(
    @CurrentDevice() device: DeviceContext,
    @Param("table") table: string,
    @Query("after") after?: string,
    @Query("limit") limit?: string,
  ) {
    return this.sync.snapshotPage(device, table, after, Number(limit));
  }

  @Get("changes")
  pull(@CurrentDevice() device: DeviceContext, @Query("since") since?: string, @Query("limit") limit?: string) {
    return this.sync.pull(device, since ?? "0", Number(limit));
  }

  @Post("changes")
  push(@CurrentDevice() device: DeviceContext, @Body() body: { baseSeq?: string; changes?: PushedChange[] }) {
    return this.sync.push(device, String(body?.baseSeq ?? "0"), Array.isArray(body?.changes) ? body.changes : []);
  }
}
