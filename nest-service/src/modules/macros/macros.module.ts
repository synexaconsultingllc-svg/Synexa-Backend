import { Module } from '@nestjs/common';
import { AutomationsModule } from '../automations/automations.module';
import { MacrosController } from './macros.controller';
import { MacrosService } from './macros.service';

// Macros (one-click actions on a ticket)
@Module({
  imports: [AutomationsModule], // TicketActionsService runs the actions
  controllers: [MacrosController],
  providers: [MacrosService],
})
export class MacrosModule {}
