import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface AdminPrincipal {
  id: string;
  email: string;
  role: 'ADMIN' | 'REVIEWER';
}

export const CurrentAdmin = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AdminPrincipal =>
    ctx.switchToHttp().getRequest().admin,
);
