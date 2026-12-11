import { Module } from '@nestjs/common';
import { CaptainAssistantsController } from './captain-assistants.controller';
import { CaptainAssistantsService } from './captain-assistants.service';

@Module({
  controllers: [CaptainAssistantsController],
  providers: [CaptainAssistantsService],
  exports: [CaptainAssistantsService],
})
export class CaptainAssistantsModule {}
