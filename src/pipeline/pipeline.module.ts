import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { LLM_PROVIDER, MockLlmProvider, OpenAiLlmProvider } from './llm-provider';
import { PipelineService } from './pipeline.service';

@Module({
  imports: [WebhooksModule],
  providers: [
    PipelineService,
    {
      provide: LLM_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get<string>('LLM_PROVIDER', 'mock') === 'openai'
          ? new OpenAiLlmProvider(
              config.get<string>('OPENAI_API_KEY', ''),
              config.get<string>('OPENAI_MODEL', 'gpt-4o-mini'),
              Number(config.get('LLM_TIMEOUT_MS', 8000)),
            )
          : new MockLlmProvider(),
    },
  ],
  exports: [PipelineService],
})
export class PipelineModule {}
