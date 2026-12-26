import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString } from 'class-validator';
import {
  AdminPrincipal,
  CurrentAdmin,
} from '../common/decorators/current-admin.decorator';
import { AdminJwtGuard } from '../common/guards/admin-jwt.guard';
import { ReviewService } from './review.service';

class DecideDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() notes?: string;
}

@ApiTags('review')
@ApiBearerAuth()
@UseGuards(AdminJwtGuard)
@Controller('review')
export class ReviewController {
  constructor(private readonly review: ReviewService) {}

  @Get('queue')
  queue(@Query('take') take?: string) {
    return this.review.listOpen(take ? Number(take) : 50);
  }

  @Post(':id/decide')
  decide(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('id') id: string,
    @Body() dto: DecideDto,
  ) {
    return this.review.decide(id, admin.id, dto.approve, dto.notes);
  }
}
