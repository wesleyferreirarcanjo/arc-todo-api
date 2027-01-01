import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { GoalBatchesService } from '../goals/goal-batches.service';
import { ControlService } from './control.service';
import { MachineGoalStateDto, MachineStartGoalDto } from './dto/machine-goals.dto';

/** A linked PC asks what its AI works on next. Bearer `amt_…`, never a user JWT; it acts as the PC's owner. */
@Controller('machine/goals')
export class MachineGoalsController {
  constructor(
    private readonly control: ControlService,
    private readonly batches: GoalBatchesService,
  ) {}

  /** Names a goal and its start text. The AI takes the goal itself with `take_job`. */
  @Post('start')
  @HttpCode(200)
  async start(@Headers('authorization') auth: string | undefined, @Body() dto: MachineStartGoalDto) {
    return this.batches.nextFor(await this.control.machineOwner(auth), dto);
  }

  /** Whether the AI took the goal, and whether it still needs one. */
  @Post('state')
  @HttpCode(200)
  async state(@Headers('authorization') auth: string | undefined, @Body() dto: MachineGoalStateDto) {
    return this.batches.stateFor(await this.control.machineOwner(auth), dto.goal_id);
  }
}
