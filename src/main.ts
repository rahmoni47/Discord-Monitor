import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();

  const configService = app.get(ConfigService);
  const port = parseInt(configService.get<string>('PORT') ?? '3000', 10);

  await app.listen(port);
  logger.log(`Discord Meet Monitor HTTP API listening on http://localhost:${port}`);
}

void bootstrap();
