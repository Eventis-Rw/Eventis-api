import { Module } from "@nestjs/common";

import { PlatformModule } from "../../platform/index.js";

import { LiveDirectoryService } from "./live-directory.service.js";

@Module({
  imports: [PlatformModule],
  providers: [LiveDirectoryService],
  exports: [LiveDirectoryService],
})
export class LiveDirectoryModule {}
