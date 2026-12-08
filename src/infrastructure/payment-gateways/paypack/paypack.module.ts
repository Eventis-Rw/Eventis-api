import { Module } from "@nestjs/common";

import { ConfigModule } from "../../../config/config.module.js";

import { PaypackClientService } from "./paypack-client.service.js";

@Module({
  imports: [ConfigModule],
  providers: [PaypackClientService],
  exports: [PaypackClientService],
})
export class PaypackModule {}
