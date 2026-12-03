import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { parseCorsOrigins } from './config/env.validation.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  // Browsers upload images straight to the media store now, so their bytes never
  // reach this process. The base64 route stays for tests and simple clients, and
  // it still travels in a JSON body: 14 MB covers a 10 MB image once base64 adds
  // its third (see MAX_IMAGE_BYTES).
  app.useBodyParser('json', { limit: '14mb' });
  app.useBodyParser('urlencoded', { limit: '14mb', extended: true });

  const config = app.get(ConfigService);
  // A deployed dashboard is served from another origin (Cloudflare Pages), so
  // the browser needs CORS. Unset means same-origin only, which is what local
  // development gets through the Vite proxy.
  const origins = parseCorsOrigins(config.get<string>('CORS_ORIGIN'));
  app.enableCors({
    origin: origins.length > 0 ? origins : false,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    maxAge: 86400,
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Social Media Studio API')
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swaggerConfig));

  const port = config.get<number>('API_PORT', 3000);
  await app.listen(port);
}

void bootstrap();
