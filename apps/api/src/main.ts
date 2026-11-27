import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { readApiPort } from './config.js';
import { setupOpenApi } from './openapi.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  setupOpenApi(app);
  await app.listen(readApiPort(process.env));
}
await bootstrap();
