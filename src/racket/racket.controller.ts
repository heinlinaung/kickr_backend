// src/racket/racket.controller.ts
import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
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
import { RacketService } from './racket.service';
import {
  ChangeCourtRefereeDto,
  RacketPreviewQueryDto,
  RacketSetupDto,
} from './dto/racket-setup.dto';
import {
  CreateRacketPairsDto,
  SwapRacketPlayersDto,
} from './dto/racket-pairs.dto';
import { RacketScoreDto } from './dto/racket-score.dto';

/**
 * Court sports (badminton, padel, table tennis, tennis, volleyball, sepak
 * takraw): format, courts, rotation and points scoring.
 *
 * New routes only — the football `teams` / `matches` / `standings` routes are
 * untouched. Football and other non-court sports get 400 here.
 */
@ApiTags('Events · Court sports')
@ApiBearerAuth()
@Controller('events/:id/racket')
@UseGuards(JwtAuthGuard)
export class RacketController {
  constructor(private readonly racket: RacketService) {}

  @Get('rules')
  @ApiOperation({
    summary: 'Options for the setup sheet',
    description:
      'Formats, race-to and best-of options, max courts and rotation modes ' +
      "for the event's sport, plus the saved setup (or null), which " +
      'includes `useReferees` and `courtReferees`.',
  })
  rules(@Param('id') id: string) {
    return this.racket.rules(id);
  }

  @Get('preview')
  @ApiOperation({
    summary: 'Footer estimate: pairs · matches · time',
    description:
      'Saved setup overridden by the query, so the sheet can recalculate ' +
      'without saving. Organizer only.',
  })
  preview(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Query() query: RacketPreviewQueryDto,
  ) {
    return this.racket.preview(id, user._id.toString(), query);
  }

  @Put('setup')
  @ApiOperation({
    summary: 'Save format, courts, rotation and scoring',
    description:
      'Allowed in join or preparation. Values are checked against the ' +
      "sport's rules. Returns the setup and the estimate. Optional " +
      '`useReferees` + `courtReferees` assign one referee per court.',
  })
  saveSetup(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: RacketSetupDto,
  ) {
    return this.racket.saveSetup(id, user._id.toString(), dto);
  }

  @Patch('courts/:court/referee')
  @ApiOperation({
    summary: 'Change the referee of one court (owner/admin)',
    description:
      'Works any time before the event is archived, including while games ' +
      'are running. `userId` must be a registered player who joined the ' +
      'event; `null` leaves the court without a referee (then only the ' +
      'owner/admin can score it). Requires `useReferees` in the setup.',
  })
  @ApiResponse({
    status: 400,
    description: 'Referees off, no such court, or the user has not joined',
  })
  @ApiResponse({ status: 403, description: 'Caller is not owner/admin' })
  changeReferee(
    @Param('id') id: string,
    @Param('court', ParseIntPipe) court: number,
    @CurrentUser() user: any,
    @Body() dto: ChangeCourtRefereeDto,
  ) {
    return this.racket.changeCourtReferee(id, user._id.toString(), court, dto);
  }

  @Get('pairs')
  @ApiOperation({ summary: 'Pairs with player ratings, and who is unpaired' })
  pairs(@Param('id') id: string) {
    return this.racket.listPairs(id);
  }

  @Post('pairs')
  @ApiOperation({
    summary: 'Create (or re-shuffle) the pairs',
    description:
      'Preparation only. Replaces all teams and matches on the event. ' +
      '`balanced` (default) pairs strong with weaker players by average ' +
      'rating and orders pairs strongest first.',
  })
  createPairs(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: CreateRacketPairsDto,
  ) {
    return this.racket.createPairs(id, user._id.toString(), dto);
  }

  @Post('pairs/swap')
  @ApiOperation({
    summary: 'Swap two players (or bring an unpaired player in)',
  })
  swap(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: SwapRacketPlayersDto,
  ) {
    return this.racket.swapPlayers(id, user._id.toString(), dto);
  }

  @Post('matches/generate')
  @ApiOperation({
    summary: 'Confirm pairs: build the matches for the rotation mode',
    description:
      'round_robin creates every match, laid out on the courts round by ' +
      'round. winner_stays / king_of_court create round 1; later rounds ' +
      'are created as results are entered, until the booked time is used.',
  })
  generate(@Param('id') id: string, @CurrentUser() user: any) {
    return this.racket.generateMatches(id, user._id.toString());
  }

  @Get('schedule')
  @ApiOperation({ summary: 'Matches grouped by round, then court' })
  schedule(@Param('id') id: string) {
    return this.racket.schedule(id);
  }

  @Patch('matches/:matchNumber')
  @ApiOperation({
    summary: 'Enter the points of each game',
    description:
      'Validated against race-to, best-of and win-by-two (with the ' +
      "sport's cap, e.g. 30-29 in badminton). Games won become " +
      'scoreA/scoreB. In winner_stays / king_of_court the first result ' +
      'creates the next match(es), returned in `next`. ' +
      'Who may score: the owner/admin on any court; otherwise only the ' +
      "referee assigned to this match's court (useReferees on), and not " +
      'while they are playing in the match.',
  })
  @ApiResponse({ status: 403, description: 'Not owner/admin or this court\'s referee' })
  @ApiResponse({ status: 409, description: 'Winner change after next match exists' })
  score(
    @Param('id') id: string,
    @Param('matchNumber', ParseIntPipe) matchNumber: number,
    @CurrentUser() user: any,
    @Body() dto: RacketScoreDto,
  ) {
    return this.racket.scoreMatch(id, user._id.toString(), matchNumber, dto);
  }

  @Get('standings')
  @ApiOperation({
    summary: 'Standings: wins, game difference, point difference',
    description: 'King of the court also returns each side\'s currentCourt.',
  })
  standings(@Param('id') id: string) {
    return this.racket.standings(id);
  }
}
