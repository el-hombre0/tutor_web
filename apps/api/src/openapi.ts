import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/** Serves Swagger UI and the OpenAPI document generated from the API controllers. */
export function setupOpenApi(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Tutor API')
    .setVersion('0.0.1')
    .addBearerAuth()
    .build();

  SwaggerModule.setup('docs', app, () =>
    SwaggerModule.createDocument(app, config),
  );
}

/** Describes a group or account reference used in education responses. */
export function namedSchema(field: 'fullName' | 'name') {
  return {
    type: 'object', required: ['id', field],
    properties: { id: { type: 'string', format: 'uuid' }, [field]: { type: 'string' } },
  };
}
