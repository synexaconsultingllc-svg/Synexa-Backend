import { IsString, Length } from 'class-validator';
import { IsId } from '../../common/is-id';

export class ShopifyConnectDto {
  @IsString() @Length(3, 200)
  shop: string; // abc-fashion.myshopify.com
}

export class ShopifyOrdersQuery {
  @IsId()
  contact_id: string;
}
