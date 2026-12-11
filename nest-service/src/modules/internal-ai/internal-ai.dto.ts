import { IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { IsId } from '../../common/is-id';

export class InternalOrdersDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsOptional()
  @IsId()
  contact_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  order_number?: string;
}

export class InternalContactsDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsOptional()
  @IsId()
  contact_id?: string;
}

export class InternalLabelsDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  label!: string;
}

export class InternalHandoffDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class InternalToolRunDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsOptional()
  @IsId()
  contact_id?: string;

  @IsId()
  tool_id!: string;

  @IsOptional()
  @IsObject()
  arguments?: Record<string, unknown>;
}
