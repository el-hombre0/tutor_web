import { Controller, Get } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AppService } from './app.service.js';
import { Public } from './auth/access-token.guard.js';

@ApiTags('Health')
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  /** Returns API and database status. */
  @Get('health')
  @Public()
  @ApiOperation({ summary: 'Check API and PostgreSQL availability' })
  @ApiOkResponse({
    description: 'API and database are available.',
    schema: healthSchema('up'),
  })
  @ApiServiceUnavailableResponse({
    description: 'API is running but PostgreSQL is unavailable.',
    schema: healthSchema('down'),
  })
  getHealth(): Promise<{ api: 'up'; database: 'up' }> {
    return this.appService.getHealth();
  }
}

function healthSchema(database: 'up' | 'down') {
  return {
    type: 'object',
    required: ['api', 'database'],
    properties: {
      api: { type: 'string', enum: ['up'] },
      database: { type: 'string', enum: [database] },
    },
  };
}
