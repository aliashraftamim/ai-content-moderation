import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Tenant } from '@prisma/client';
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { ApiKeyGuard } from '../common/guards/api-key.guard';
import { ModerationService } from './moderation.service';

class SubmitDto {
  @IsOptional() @IsString() @MaxLength(128) externalId?: string;
  @IsOptional() @IsString() @MaxLength(10000) text?: string;
  @IsOptional() @IsUrl() imageUrl?: string;
  @IsOptional() @IsObject() metadata?: Record<string, unknown>;
  @IsOptional() @IsBoolean() sync?: boolean;
}

@ApiTags('moderation')
@ApiHeader({ name: 'x-api-key', required: true })
@UseGuards(ApiKeyGuard)
@Controller('moderation')
export class ModerationController {
  constructor(private readonly moderation: ModerationService) {}

  /** Submit content. Async by default (202 + webhook); sync=true decides inline. */
  @Post('items')
  @HttpCode(202)
  submit(@CurrentTenant() tenant: Tenant, @Body() dto: SubmitDto) {
    return this.moderation.submit(tenant, dto);
  }

  @Get('items')
  list(
    @CurrentTenant() tenant: Tenant,
    @Query('status') status?: string,
    @Query('take') take?: string,
  ) {
    return this.moderation.listForTenant(tenant.id, status, take ? Number(take) : 50);
  }

  @Get('items/:id')
  get(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.moderation.getForTenant(tenant.id, id);
  }
}
