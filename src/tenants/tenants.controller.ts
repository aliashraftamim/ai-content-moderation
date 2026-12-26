import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
} from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator';
import { AdminJwtGuard } from '../common/guards/admin-jwt.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantsService } from './tenants.service';

class CreateTenantDto {
  @IsString() name!: string;
  @IsOptional() @IsUrl() webhookUrl?: string;
}

class UpdatePolicyDto {
  @IsOptional() @IsNumber() @Min(0) @Max(1) flagThreshold?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1) blockThreshold?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) categories?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) blocklist?: string[];
  @IsOptional() @IsIn(['REVIEW', 'FAIL_OPEN', 'FAIL_CLOSED']) failMode?: string;
}

@ApiTags('tenants')
@ApiBearerAuth()
@UseGuards(AdminJwtGuard, RolesGuard)
@Roles('ADMIN')
@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @Post()
  create(@Body() dto: CreateTenantDto) {
    return this.tenants.create(dto.name, dto.webhookUrl);
  }

  @Get()
  list() {
    return this.tenants.list();
  }

  @Get(':id/policy')
  getPolicy(@Param('id') id: string) {
    return this.tenants.getPolicy(id);
  }

  @Patch(':id/policy')
  updatePolicy(@Param('id') id: string, @Body() dto: UpdatePolicyDto) {
    return this.tenants.updatePolicy(id, dto as Record<string, unknown>);
  }
}
