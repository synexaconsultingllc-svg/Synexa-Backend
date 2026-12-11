import { Module } from '@nestjs/common';
import { ShopifyController } from './shopify.controller';
import { ShopifyService } from './shopify.service';

@Module({
  controllers: [ShopifyController],
  providers: [ShopifyService],
  exports: [ShopifyService], // the webhooks module uses it for Shopify webhooks
})
export class ShopifyModule {}
