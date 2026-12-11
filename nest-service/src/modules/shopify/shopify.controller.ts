import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AdminOnly, Public, Store, StoreContext } from '../../common/decorators';
import { ShopifyConnectDto, ShopifyOrdersQuery } from './shopify.dto';
import { ShopifyService } from './shopify.service';

@Controller('shopify')
export class ShopifyController {
  constructor(private readonly shopify: ShopifyService) {}

  /** POST /shopify/connect  { shop: "abc.myshopify.com" } (administrators) → { install_url } to open in the browser */
  @AdminOnly()
  @Post('connect')
  connect(@Store() store: StoreContext, @Body() dto: ShopifyConnectDto) {
    return this.shopify.installUrl(store, dto.shop);
  }

  /** GET /shopify/callback — Shopify sends the admin back here after they approve the app */
  @Public()
  @Get('callback')
  async callback(@Query() query: Record<string, string>, @Res() res: Response) {
    res.redirect(await this.shopify.finishInstall(query));
  }

  /** GET /shopify/orders?contact_id=… — the customer's orders, for the ticket sidebar */
  @Get('orders')
  orders(@Store() store: StoreContext, @Query() query: ShopifyOrdersQuery) {
    return this.shopify.orders(store, query.contact_id);
  }
}
