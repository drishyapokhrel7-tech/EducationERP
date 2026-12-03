import { Module } from "@nestjs/common";
import { SyncService } from "./sync.service";
import { SyncController, SyncDevicesController } from "./sync.controller";
import { DeviceAuthGuard } from "./device-auth.guard";

@Module({
  providers: [SyncService, DeviceAuthGuard],
  controllers: [SyncDevicesController, SyncController],
})
export class SyncModule {}
