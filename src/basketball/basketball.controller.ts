// src/basketball/basketball.controller.ts
import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { BasketballService } from './basketball.service';
import {
  BasketballPlayDto,
  BasketballPreviewQueryDto,
  BasketballSetupDto,
  CreateBasketballTeamsDto,
  SwapBasketballPlayersDto,
} from './dto/basketball.dto';

/**
 * Basketball pickup games: set up games (format, how a game ends, who plays
 * next), teams with subs, live scoring (+1/+2/+3, fouls, undo, end game),
 * results and standings. Only `sportType: basketball` events; others get 400.
 */
@ApiTags('Events · Basketball')
@ApiBearerAuth()
@Controller('events/:id/basketball')
@UseGuards(JwtAuthGuard)
export class BasketballController {
  constructor(private readonly basketball: BasketballService) {}

  @Get('rules')
  @ApiOperation({
    summary: 'Options for the "Set up games" sheet, plus the saved setup',
  })
  rules(@Param('id') id: string) {
    return this.basketball.rules(id);
  }

  @Get('preview')
  @ApiOperation({
    summary: 'Sheet footer: "3 teams of 5 · 2 extra players join as subs"',
    description: 'Saved setup overridden by the query. Organizer only.',
  })
  preview(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Query() query: BasketballPreviewQueryDto,
  ) {
    return this.basketball.preview(id, user._id.toString(), query);
  }

  @Put('setup')
  @ApiOperation({
    summary: 'Save format, game end and next-game rule (owner/admin)',
    description: 'Allowed in join, preparation or ready_to_play.',
  })
  saveSetup(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: BasketballSetupDto,
  ) {
    return this.basketball.saveSetup(id, user._id.toString(), dto);
  }

  @Get('teams')
  @ApiOperation({
    summary: 'Teams with players (subs included) and unassigned',
  })
  teams(@Param('id') id: string) {
    return this.basketball.listTeams(id);
  }

  @Post('teams')
  @ApiOperation({
    summary: 'Build or "Shuffle" the teams (owner/admin)',
    description:
      "Full teams of the format's size; extra players join the first teams " +
      'as subs. Replaces all teams and games. Build stage only.',
  })
  createTeams(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: CreateBasketballTeamsDto,
  ) {
    return this.basketball.createTeams(id, user._id.toString(), dto);
  }

  @Post('teams/swap')
  @ApiOperation({ summary: 'Swap two players, or bring an unassigned one in' })
  swap(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: SwapBasketballPlayersDto,
  ) {
    return this.basketball.swapPlayers(id, user._id.toString(), dto);
  }

  @Post('games/start')
  @ApiOperation({
    summary: '"Start games": game 1 = Team A vs Team B, the rest wait',
    description:
      'Replaces any existing games. Build stage or playing. Returns the ' +
      'same body as GET games/live.',
  })
  start(@Param('id') id: string, @CurrentUser() user: any) {
    return this.basketball.startGames(id, user._id.toString());
  }

  @Get('games/live')
  @ApiOperation({
    summary: 'Live tab: current game, plays (newest first), up next',
  })
  live(@Param('id') id: string) {
    return this.basketball.live(id);
  }

  @Get('games')
  @ApiOperation({ summary: 'Results tab: finished games, newest first' })
  results(@Param('id') id: string) {
    return this.basketball.results(id);
  }

  @Get('games/:matchNumber')
  @ApiOperation({ summary: 'One game in full' })
  game(
    @Param('id') id: string,
    @Param('matchNumber', ParseIntPipe) matchNumber: number,
  ) {
    return this.basketball.game(id, matchNumber);
  }

  @Post('games/:matchNumber/plays')
  @ApiOperation({
    summary: '+1 / +2 / +3 or a foul (owner/admin/referee)',
    description:
      'In first-to-N the winning basket ends the game and creates the next ' +
      'one (`ended: true`). Returns the same body as GET games/live.',
  })
  @ApiResponse({ status: 409, description: 'The game has already ended' })
  addPlay(
    @Param('id') id: string,
    @Param('matchNumber', ParseIntPipe) matchNumber: number,
    @CurrentUser() user: any,
    @Body() dto: BasketballPlayDto,
  ) {
    return this.basketball.addPlay(id, user._id.toString(), matchNumber, dto);
  }

  @Post('games/:matchNumber/undo')
  @ApiOperation({
    summary: '"Undo last" (owner/admin/referee)',
    description:
      'Removes the last play. On a game with no plays yet, reopens the ' +
      'previous game (restoring the waiting line and streak, and taking ' +
      'back its winning basket when it ended on one).',
  })
  undo(
    @Param('id') id: string,
    @Param('matchNumber', ParseIntPipe) matchNumber: number,
    @CurrentUser() user: any,
  ) {
    return this.basketball.undo(id, user._id.toString(), matchNumber);
  }

  @Post('games/:matchNumber/end')
  @ApiOperation({
    summary: '"End game" (owner/admin/referee)',
    description: 'Creates the next game from the rotation. 400 when tied.',
  })
  end(
    @Param('id') id: string,
    @Param('matchNumber', ParseIntPipe) matchNumber: number,
    @CurrentUser() user: any,
  ) {
    return this.basketball.endGame(id, user._id.toString(), matchNumber);
  }

  @Post('games/:matchNumber/next-period')
  @ApiOperation({
    summary: 'Next quarter / half (timed games); team fouls reset',
  })
  nextPeriod(
    @Param('id') id: string,
    @Param('matchNumber', ParseIntPipe) matchNumber: number,
    @CurrentUser() user: any,
  ) {
    return this.basketball.nextPeriod(id, user._id.toString(), matchNumber);
  }

  @Get('standings')
  @ApiOperation({ summary: 'Wins, point difference, best win streak' })
  standings(@Param('id') id: string) {
    return this.basketball.standings(id);
  }
}
