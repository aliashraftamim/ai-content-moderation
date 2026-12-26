import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  app.use(helmet());
  app.enableCors();
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );

  const swagger = new DocumentBuilder()
    .setTitle('AI Content Moderation API')
    .setDescription(
      'Rule checks -> LLM verdict -> threshold decision, with a human review ' +
        'queue, per-tenant policies, signed webhooks and a full audit log. ' +
        'Client endpoints use the x-api-key header; admin endpoints use Bearer JWT.',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', name: 'x-api-key', in: 'header' }, 'api-key')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swagger));

  const port = Number(config.get('PORT', 3000));
  await app.listen(port);
  new Logger('Bootstrap').log(`Listening on http://localhost:${port} (docs at /docs)`);
}

void bootstrap();
