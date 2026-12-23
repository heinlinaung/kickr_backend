import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  HttpCode,
  Body,
  Param,
  ParseIntPipe,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiBearerAuth,
  ApiQuery,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { multerMemoryImageOptions } from '../common/upload/multer-memory.config';
import { EventsService } from './events.service';
import { CreateEventDto } from './dto/create-event.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import { UpdatePlayersDurationDto } from './dto/update-players-duration.dto';
import { UpdateEventStatusDto } from './dto/update-event-status.dto';
import { GenerateTeamsDto } from './dto/generate-teams.dto';
import { GenerateMatchesDto } from './dto/generate-matches.dto';
import { AssignTeamPlayersDto } from './dto/assign-team-players.dto';
import { AddMatchDto } from './dto/add-match.dto';
import { UpdateMatchScoreDto } from './dto/update-match-score.dto';
import { SubmitResultDto } from './dto/submit-result.dto';
import { SubmitMvpDto } from './dto/submit-mvp.dto';
import { GiveMvpAwardDto } from '../awards/dto/give-mvp-award.dto';
import { CancelEventDto } from './dto/cancel-event.dto';
import { SubmitPaymentDto } from './dto/submit-payment.dto';
import { ReviewPaymentDto } from './dto/review-payment.dto';
import { ReviewProposalDto } from './dto/review-proposal.dto';
import { AssignPlayersDto } from './dto/assign-players.dto';
import { SideReadyDto } from './dto/side-ready.dto';
import { ListPlayersQueryDto } from './dto/list-players-query.dto';
import { ResubmitProposalDto } from './dto/resubmit-proposal.dto';
import { RespondInvitationDto } from './dto/respond-invitation.dto';
import { AddGuestDto } from './dto/add-guest.dto';
import { SetGuestApprovalDto } from './dto/set-guest-approval.dto';
import { SetTeamMemberRoleDto } from './dto/set-team-member-role.dto';
import { SetTeamFormationDto } from './dto/set-team-formation.dto';

@ApiTags('Events')
@ApiBearerAuth()
@Controller('events')
@UseGuards(JwtAuthGuard)
export class EventsController {
  constructor(private eventsService: EventsService) {}

  @Get()
  @ApiOperation({
    summary: 'Discover events',
    description:
      'Every PUBLIC event, plus every event the caller has joined or holds a ' +
      'pending invitation to — private ones included, because being on the ' +
      'roster (or invited to it) is the permission. Each row carries ' +
      '`joinedByMe` and `invitedByMe`, so a mixed list can be told apart; do not assume ' +
      'a row from here is public. Roster membership is the test, not group ' +
      'membership: a private event you have not joined stays hidden even from ' +
      'a member of the owning group — use GET /events/group/:groupId for a ' +
      'group schedule. FINISHED events are hidden by default: `after_match` ' +
      'and `done` are excluded unless asked for explicitly, since a played ' +
      'fixture is history rather than something to turn up to. An explicit ' +
      '?status=done or ?status=after_match still returns them. NOTE: there is ' +
      'still no default DATE filter here, unlike /events/joined and ' +
      '/events/group/:groupId — a past-dated event that is still `join` or ' +
      '`playing` is returned by default. Pass includeExpired=false to hide ' +
      'those, or ?from= to set your own floor.',
  })
  @ApiQuery({
    name: 'region',
    required: false,
    example: 'Myanmar',
    description:
      "Filters by the owning group's country OR city. Group values are " +
      'stored lowercase and the input is lowercased before matching, so ' +
      'casing does not matter. Exact whole-value match, not a substring. ' +
      'Events with no group are excluded when set.',
  })
  @ApiQuery({
    name: 'near',
    required: false,
    example: '16.8409,96.1735',
    description: 'Latitude,longitude. Pairs with `radius`.',
  })
  @ApiQuery({
    name: 'radius',
    required: false,
    example: 10000,
    description: 'Search radius in metres around `near`. Defaults to 10000.',
  })
  @ApiQuery({ name: 'from', required: false, example: '2026-08-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-08-31' })
  @ApiQuery({ name: 'status', required: false, example: 'join' })
  @ApiQuery({
    name: 'includeExpired',
    required: false,
    example: false,
    description:
      'Include events whose DATE has passed. Defaults to TRUE here — unlike ' +
      '/events/joined and /events/group/:id, which default to false — because ' +
      'flipping it would silently drop rows from existing clients. Pass ' +
      'includeExpired=false to hide past-dated events. ' +
      'This is a DATE rule and is independent of the status exclusion: ' +
      '`after_match` and `done` are already hidden unless asked for by name, ' +
      'and an event can be past-dated while still `join` because nobody ' +
      'advanced it. An explicit ?from= overrides this floor.',
  })
  @ApiQuery({
    name: 'sports',
    required: false,
    example: 'football,badminton',
    description:
      'Comma-separated sport values (see GET /sport-types). Matches the ' +
      "event's own sportType; an event without one falls back to its " +
      "group's sportType.",
  })
  list(
    @CurrentUser() user: any,
    @Query('region') region?: string,
    @Query('near') near?: string,
    @Query('radius') radius?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('status') status?: string,
    @Query('includeExpired') includeExpired?: string,
    @Query('sports') sports?: string,
  ) {
    return this.eventsService.list(user._id.toString(), {
      region,
      near,
      radius: radius === undefined ? undefined : Number(radius),
      from,
      to,
      status,
      sports,
      // Explicitly compared to 'false' rather than reusing the
      // `=== 'true'` idiom from the other routes: those default to FALSE, so
      // an absent param correctly reads as false there. Here the default is
      // TRUE, and `undefined === 'true'` would be false — silently inverting
      // the default and hiding expired events for every caller.
      includeExpired:
        includeExpired === undefined ? true : includeExpired !== 'false',
    });
  }

  /**
   * Declared BEFORE `@Get(':id')` — same reason as `joined` below: a bare
   * `search` would otherwise be matched as an event id and 404.
   */
  @Get('search')
  @ApiOperation({
    summary: 'Free-text search over events the caller can see',
    description:
      'Case-insensitive substring match on title and description, soonest ' +
      'first. Visibility matches GET /events: public events, events the ' +
      'caller joined, and events of groups the caller is an approved member ' +
      'of — so a private group event IS findable by its members (and only ' +
      'them). Expired, `done` and `cancelled` events are hidden unless ' +
      'includeExpired=true. Returns a page: `{ items, nextCursor, hasMore }`. ' +
      'Ordered by date ascending, not by relevance. An empty query returns ' +
      'an empty page.',
  })
  @ApiQuery({ name: 'q', required: true, example: 'friday night' })
  @ApiQuery({
    name: 'includeExpired',
    required: false,
    example: false,
    description: 'Include past and `done` events. Defaults to false.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    example: 20,
    description: 'Page size, 1-50. Defaults to 20.',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    description:
      'Opaque pagination cursor. Pass `nextCursor` from the previous ' +
      'response verbatim; omit for the first page. Invalid values give 400.',
  })
  searchEvents(
    @CurrentUser() user: any,
    @Query('q') q?: string,
    @Query('includeExpired') includeExpired?: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.eventsService.search(
      q ?? '',
      includeExpired === 'true',
      limit === undefined ? undefined : Number(limit),
      cursor,
      user._id.toString(),
    );
  }

  /**
   * Declared BEFORE `@Get(':id')` on purpose — Nest matches routes in
   * declaration order, and `joined` would otherwise be swallowed as an `:id`
   * (yielding a 404 for a malformed ObjectId rather than this list).
   *
   * Named for the RELATIONSHIP, not possession: a user also *owns* events they
   * created, so `/events/mine` read as "events I created" — the opposite of
   * what this returns. It also leaves `/events/created` free for that.
   */
  @Get('joined')
  @ApiOperation({
    summary: 'Events the caller has joined or been invited to, soonest first',
    description:
      'Every event where the caller is on the roster OR holds a pending ' +
      'invitation (e.g. a challenge match) — including private group events. ' +
      'Each row carries `joinedByMe` / `invitedByMe`; an invited row should ' +
      'be answered via POST /events/:id/invitation/respond. Expired and `done` ' +
      'events are hidden unless includeExpired=true. An event you have left, ' +
      'or an invitation you declined, is excluded.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    example: 'join',
    description: 'Optional lifecycle filter.',
  })
  @ApiQuery({
    name: 'includeExpired',
    required: false,
    example: false,
    description:
      'Expired events (date before today) and `done` events are hidden by ' +
      'default. Set true for the history view.',
  })
  listJoined(
    @CurrentUser() user: any,
    @Query('status') status?: string,
    @Query('includeExpired') includeExpired?: string,
  ) {
    return this.eventsService.listJoined(
      user._id.toString(),
      status,
      includeExpired === 'true',
    );
  }

  /**
   * Declared BEFORE `@Get(':id')` on purpose — Nest matches routes in
   * declaration order, and `group` would otherwise be swallowed as an `:id`.
   */
  @Get('group/:groupId')
  @ApiOperation({
    summary: "All of one group's events, soonest first",
    description:
      'Approved members see every event in the group, public or private. ' +
      'Everyone else sees only the public ones, plus any event they are ' +
      'invited to or joined (e.g. a challenge match they were invited to). ' +
      'A private group 403s non-members unless they hold such an ' +
      'invitation/roster spot, in which case only those events are listed. Also includes challenge ' +
      'events where this group is the opponent (`opponentGroupId`), once ' +
      'the group has accepted the proposal. Expired and `done` events are ' +
      'excluded unless includeExpired=true. Optionally filter by lifecycle ' +
      'status.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    example: 'join',
    description:
      'Optional lifecycle filter: join | preparation | ready_to_play | ' +
      'playing | after_match | done.',
  })
  @ApiQuery({
    name: 'includeExpired',
    required: false,
    example: false,
    description:
      'Expired events (date before today) and `done` events are hidden by ' +
      'default. Set true for the history view.',
  })
  @ApiResponse({ status: 404, description: 'Group not found' })
  listByGroup(
    @Param('groupId') groupId: string,
    @CurrentUser() user: any,
    @Query('status') status?: string,
    @Query('includeExpired') includeExpired?: string,
  ) {
    return this.eventsService.listByGroup(
      groupId,
      user._id.toString(),
      status,
      includeExpired === 'true',
    );
  }

  @Post()
  create(@CurrentUser() user: any, @Body() dto: CreateEventDto) {
    return this.eventsService.create(user._id.toString(), dto);
  }

  // GET :id (event detail) lives in PublicEventsController — it is publicly
  // readable with OPTIONAL auth, which a class-level JwtAuthGuard cannot
  // express. Registered after this controller so the static routes above
  // (search, joined, …) keep matching first.

  @Patch(':id')
  @ApiOperation({ summary: 'Edit an event (organizer only, not once done)' })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  @ApiResponse({ status: 400, description: 'Event is already done' })
  update(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: UpdateEventDto,
  ) {
    return this.eventsService.update(id, user._id.toString(), dto);
  }

  @Patch(':id/players-duration')
  @ApiOperation({
    summary: 'Change the player count and/or duration of an event',
    description:
      'Shortcut for the two most-edited fields. Send `maxPlayers`, ' +
      '`duration` (minutes, 60-1440), or both. Organizer only, not once ' +
      'done. Raising maxPlayers promotes players from the waitlist.',
  })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  @ApiResponse({
    status: 400,
    description:
      'Event is done, no field sent, or maxPlayers below the joined count',
  })
  updatePlayersAndDuration(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: UpdatePlayersDurationDto,
  ) {
    return this.eventsService.updatePlayersAndDuration(
      id,
      user._id.toString(),
      dto,
    );
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an event (organizer only, not once done)' })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  remove(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.remove(id, user._id.toString());
  }

  @Patch(':id/status')
  @ApiOperation({
    summary: 'Advance the event lifecycle',
    description:
      "Sport-aware, keyed on the sport type's matchProvided flag. " +
      'MATCH PROVIDED: join -> preparation -> ready_to_play -> ' +
      'playing -> after_match -> done. ready_to_play is where the teams are ' +
      'final and reviewable but the match has not kicked off — the roster ' +
      'is frozen, so shuffling is refused there. Two reverse edges: ' +
      'preparation may revert to join (reopening registration), and ' +
      'ready_to_play may revert to preparation (to re-shuffle a wrong team ' +
      'set). matchProvided: false (and every CHALLENGE event) skips ' +
      'preparation: join -> ready_to_play -> ' +
      'playing -> after_match -> done, with ready_to_play reverting to join ' +
      'and doubling as the team-building stage. done is terminal for all. ' +
      'BREAKING: preparation -> playing is no longer legal and now 409s — ' +
      'kick-off must pass through ready_to_play.',
  })
  @ApiResponse({ status: 409, description: 'Illegal transition' })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  setStatus(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: UpdateEventStatusDto,
  ) {
    return this.eventsService.setStatus(id, user._id.toString(), dto.status);
  }

  @Post(':id/join')
  @ApiOperation({
    summary: 'Join an event (or its waitlist when full)',
    description:
      'Joins the event while it is in `join` and under `maxPlayers`. When ' +
      'the event is FULL, the caller is added to the waitlist instead and ' +
      'the response carries `waitlisted: true` and `waitlistPosition`. When ' +
      'a spot frees up (a player leaves or is removed, a guest is withdrawn, ' +
      'the organizer raises `maxPlayers`, or registration reopens) the first ' +
      'person on the waitlist is moved onto the roster automatically and ' +
      'gets a notification.',
  })
  join(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.join(id, user._id.toString());
  }

  @Get(':id/waitlist')
  @ApiOperation({
    summary: "List an event's waitlist in queue order",
    description:
      "Oldest first. `myPosition` is the caller's 1-based place in the " +
      'queue, or null when they are not waiting.',
  })
  getWaitlist(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.getWaitlist(id, user._id.toString());
  }

  @Delete(':id/join')
  @ApiOperation({
    summary: 'Leave an event or its waitlist',
    description:
      'Leaving the waitlist is always allowed. Leaving the roster frees a ' +
      'spot, which goes to the first person on the waitlist automatically.',
  })
  leave(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.leave(id, user._id.toString());
  }

  @Get(':id/players')
  @ApiOperation({
    summary: 'List the players of an event',
    description:
      'Normal events: the roster — joined players and approved guests. ' +
      'Challenge events: EVERY invited player on both sides, each with a ' +
      '`flag` — `approved` (accepted), `reject` (declined or invitation ' +
      'withdrawn; see `inviteRejectReason`) or `not_submit` (not answered ' +
      'yet). Filter with `?flag=` and/or `?groupId=` (one side).',
  })
  @ApiResponse({
    status: 400,
    description:
      'Invalid id, `flag`/`groupId` on a non-challenge event, or `groupId` ' +
      'not one of the two challenge groups',
  })
  @ApiResponse({ status: 404, description: 'Event not found' })
  players(@Param('id') id: string, @Query() query: ListPlayersQueryDto) {
    return this.eventsService.listPlayers(id, query);
  }

  /**
   * Note the two ids: `:id` is the event, `:userId` is the player being
   * removed. The organizer is taken from the token, never from the path.
   */
  @Delete(':id/players/:userId')
  @ApiOperation({
    summary: 'Remove a player from the event (organizer)',
    description:
      'Organizer-only, and only while the event is in `join` — past that ' +
      'teams and fixtures reference the roster, so reopen registration ' +
      '(preparation -> join) before removing anyone. The roster row is ' +
      'cancelled rather than deleted, so it reactivates if they rejoin, and ' +
      '`joinedCount` is decremented. Use DELETE /events/:id/join for the ' +
      'caller leaving of their own accord.',
  })
  @ApiResponse({ status: 400, description: 'Event is past `join`' })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  @ApiResponse({
    status: 404,
    description: 'Unknown event, or that user has not joined',
  })
  removePlayer(
    @Param('id') id: string,
    @Param('userId') targetUserId: string,
    @CurrentUser() user: any,
  ) {
    return this.eventsService.removePlayer(
      id,
      user._id.toString(),
      targetUserId,
    );
  }

  // --- Check-in & attendance ---------------------------------------------

  @Post(':id/check-in')
  @ApiOperation({
    summary: 'Check yourself in at the venue (QR scan)',
    description:
      'Only on events created with `checkInEnabled`. The caller must be on ' +
      'the roster. Open from 2 hours before kick-off (while in `join`) and ' +
      'through `preparation`, `ready_to_play` and `playing`; closed from ' +
      '`after_match`. Idempotent — a second scan keeps the first time. ' +
      'Returns `{ playerId, userId, type, guestName, checkedIn, ' +
      'checkInTime, checkedInBy }`.',
  })
  @ApiResponse({
    status: 400,
    description: 'Check-in not enabled, not open yet, or closed',
  })
  @ApiResponse({ status: 403, description: 'Caller has not joined' })
  @ApiResponse({ status: 404, description: 'Event not found' })
  checkIn(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.checkInSelf(id, user._id.toString());
  }

  @Put(':id/players/:playerId/check-in')
  @ApiOperation({
    summary: 'Mark a player arrived (organizer)',
    description:
      "Owner/admin (or the event creator). `playerId` is the player's user " +
      'id, or the roster row id for a guest/anonymous player. Allowed from ' +
      '2 hours before kick-off up to and including `after_match`, so the ' +
      'list can be fixed before charging. Idempotent. With check-in on, ' +
      'only checked-in players are charged and can have prepaid deducted.',
  })
  @ApiResponse({ status: 400, description: 'Check-in not enabled or closed' })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  @ApiResponse({ status: 404, description: 'Player not on this event' })
  markCheckedIn(
    @Param('id') id: string,
    @Param('playerId') playerId: string,
    @CurrentUser() user: any,
  ) {
    return this.eventsService.setPlayerCheckIn(
      id,
      user._id.toString(),
      playerId,
      true,
    );
  }

  @Delete(':id/players/:playerId/check-in')
  @ApiOperation({
    summary: "Undo a player's check-in (organizer)",
    description: 'Same rules as the PUT. Idempotent.',
  })
  @ApiResponse({ status: 400, description: 'Check-in not enabled or closed' })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  @ApiResponse({ status: 404, description: 'Player not on this event' })
  unmarkCheckedIn(
    @Param('id') id: string,
    @Param('playerId') playerId: string,
    @CurrentUser() user: any,
  ) {
    return this.eventsService.setPlayerCheckIn(
      id,
      user._id.toString(),
      playerId,
      false,
    );
  }

  // --- Teams & fixtures (spec §4.3) ---------------------------------------

  @Post(':id/teams/generate')
  @ApiOperation({
    summary: 'Create the teams and the fixture list (organizer, preparation)',
    description:
      'Creates `teamsCount` EMPTY teams and the FULL double round-robin ' +
      'fixture list — every pair meets twice, so n teams produce n*(n-1) ' +
      'matches (2 teams = 2, 3 = 6, 4 = 12). The list is no longer trimmed ' +
      'to what fits the booked slot, which is why GET /events/:id/matches ' +
      'used to show only two or three fixtures. ' +
      'Name the teams by sending `colors` — one per team, length must equal ' +
      'teamsCount, and they must be distinct. Spelling is NOT validated, so ' +
      'any label is accepted. Omit `colors` to use the built-in vocabulary. ' +
      'Returns ONLY a success message: read the teams back from ' +
      'GET /events/:id/teams (you need their ids to assign players) and the ' +
      'fixtures from GET /events/:id/matches. ' +
      'Assign players with PATCH /events/:id/teams/:teamId. ' +
      'Re-running replaces the previous teams and fixtures. ' +
      'SIDE EFFECT: teamsCount is written to event.teamCount, so a later ' +
      'POST /events/:id/shuffle — which takes no body and reads only that ' +
      'field — reproduces the same split.',
  })
  @ApiResponse({
    status: 201,
    description:
      'Teams and fixtures created. The body carries a message and nothing ' +
      'else — teams, matches, matchCount and schedule are no longer returned.',
    schema: {
      example: { data: { message: 'Teams created successfully' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'colors length does not equal teamsCount, colours are not distinct, ' +
      'match duration does not fit the event, or wrong state',
  })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  @ApiResponse({ status: 404, description: 'Event not found' })
  generateTeams(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: GenerateTeamsDto,
  ) {
    return this.eventsService.generateTeams(id, user._id.toString(), dto);
  }

  // --- Guests (+1 / +2) ----------------------------------------------------

  @Post(':id/guests')
  @ApiOperation({
    summary: 'Add a guest who has no account (+1 / +2)',
    description:
      'The caller must already have JOINED the event — a guest is somebody ' +
      "else's plus-one. `join` state only. Created PENDING: the guest is not " +
      'on the roster and does not count toward capacity until an organizer ' +
      'approves them. At most 2 guests per member, counting pending and ' +
      'approved but not rejected, so a rejection does not burn an allowance. ' +
      'A guest has no account: `guestName` is all the system knows. ' +
      'A group OWNER/ADMIN (no allowance) may send `count` to add several ' +
      'numbered guests at once: `{ guestName: "mg mg", count: 3 }` creates ' +
      '"mg mg 1", "mg mg 2", "mg mg 3", and the next batch continues at ' +
      '"mg mg 4". With `count` the response is `{ message, guests: [...] }`.',
  })
  @ApiResponse({ status: 400, description: 'Not in `join`, or allowance used' })
  @ApiResponse({
    status: 403,
    description:
      'Caller has not joined the event, or sent `count` > 1 without being a group owner/admin',
  })
  addGuest(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: AddGuestDto,
  ) {
    return this.eventsService.addGuest(id, user._id.toString(), dto);
  }

  @Get(':id/guests')
  @ApiOperation({
    summary: 'Guests on the event',
    description:
      'An organizer sees every guest, since they decide. Anyone else sees ' +
      'approved guests plus their OWN pending and rejected ones — you can ' +
      'follow the decision on someone you brought without reading everyone ' +
      "else's pending list. Approved guests also appear in " +
      'GET /events/:id/players with `type: "guest"`.',
  })
  listGuests(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.listGuests(id, user._id.toString());
  }

  @Patch(':id/guests/:guestId/approval')
  @ApiOperation({
    summary: 'Approve or reject a guest (organizer)',
    description:
      'Approving is what puts the guest on the roster and increments ' +
      '`joinedCount`. Capacity is a SOFT limit: an approved guest may push the ' +
      'event past `maxPlayers` rather than being refused, which makes `isFull` ' +
      'true and closes joining for everyone else. Rejecting leaves them off ' +
      'the roster. Idempotent — re-approving does not count twice. `pending` ' +
      'is not an accepted value.',
  })
  @ApiResponse({ status: 400, description: 'Malformed guest id' })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  @ApiResponse({ status: 404, description: 'Guest not found for this event' })
  setGuestApproval(
    @Param('id') id: string,
    @Param('guestId') guestId: string,
    @CurrentUser() user: any,
    @Body() dto: SetGuestApprovalDto,
  ) {
    return this.eventsService.setGuestApproval(
      id,
      user._id.toString(),
      guestId,
      dto,
    );
  }

  @Delete(':id/guests/:guestId')
  @ApiOperation({
    summary: 'Withdraw a guest (sponsor or organizer)',
    description:
      'Callable by the member who added the guest, or by an organizer. The ' +
      'row is cancelled rather than deleted, so it survives as a record of ' +
      'who was brought and what was decided. An approved guest gives their ' +
      'capacity back.',
  })
  @ApiResponse({
    status: 403,
    description: 'Neither the sponsor nor an organizer',
  })
  @ApiResponse({ status: 404, description: 'Guest not found for this event' })
  removeGuest(
    @Param('id') id: string,
    @Param('guestId') guestId: string,
    @CurrentUser() user: any,
  ) {
    return this.eventsService.removeGuest(id, user._id.toString(), guestId);
  }

  // --- Payments ------------------------------------------------------------

  @Get(':id/payments')
  @ApiTags('Payment & Funds')
  @ApiOperation({
    summary: 'Payment status for the event',
    description:
      'Role-aware: the group cashier (or the creator for non-group events) ' +
      'and the organizer get every member; anyone else gets only their own ' +
      'line. One line per member — the joined roster plus anyone with a ' +
      'payment row — so members who never submitted appear as unpaid. Each ' +
      'line carries `member`, `paymentStatus` (paid | unpaid), ' +
      '`balanceStatus` (UNPAID | PENDING | PARTIAL | APPROVED | OVERPAID), ' +
      '`paidAmount`, `owedAmount` and `payment` (the submission row — ' +
      'method, status, proof, reviewer, reject reason — or null). Paged: ' +
      '`{ items, nextCursor, hasMore }`, ordered by member id.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['paid', 'unpaid'],
    description:
      'Optional. `paid`: nothing owed at the current price. `unpaid`: ' +
      'anything still owed — no submission, awaiting review, rejected or ' +
      'part-paid. Omit for everyone.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    example: 20,
    description: 'Page size, 1-50. Defaults to 20.',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    description:
      'Opaque pagination cursor. Pass `nextCursor` from the previous ' +
      'response verbatim; omit for the first page. Invalid values give 400.',
  })
  @ApiResponse({ status: 400, description: 'Invalid status or cursor' })
  @ApiResponse({ status: 404, description: 'Event not found' })
  listPayments(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    if (status !== undefined && status !== 'paid' && status !== 'unpaid') {
      throw new BadRequestException('status must be one of: paid, unpaid');
    }
    return this.eventsService.listPayments(id, user._id.toString(), {
      status,
      limit: limit === undefined ? undefined : Number(limit),
      cursor,
    });
  }

  @Post(':id/payments')
  @ApiTags('Payment & Funds')
  @UseInterceptors(FileInterceptor('file', multerMemoryImageOptions))
  @ApiOperation({
    summary: 'Submit YOUR payment for review (joined players)',
    description:
      'Multipart. `method` is cash or bank_transfer; bank transfers must ' +
      'attach the receipt screenshot as `file` (JPEG/PNG/WebP, 10MB max) — ' +
      'cash is a bare claim the cashier confirms in person. Goes to the ' +
      "group's cashier for review (event creator for non-group events). " +
      'Resubmitting while `submitted` replaces your claim; after a rejection ' +
      'it clears the verdict and goes back to review; an approved payment ' +
      'refuses further submissions. This REPLACED the organizer mark-paid ' +
      'endpoint (PATCH :id/payments/:memberId) on 2026-10-03.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Not on the roster, missing bank-transfer proof, or already approved',
  })
  @ApiResponse({ status: 404, description: 'Event not found' })
  submitPayment(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: SubmitPaymentDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.eventsService.submitPayment(id, user._id.toString(), dto, file);
  }

  @Patch(':id/payments/:memberId/review')
  @ApiTags('Payment & Funds')
  @ApiOperation({
    summary: "Approve or reject a member's payment (cashier)",
    description:
      "Group events: only the group's CASHIER (group.cashierId — appointed " +
      'by the owner via PATCH /groups/:id/cashier); blocked with 400 while ' +
      'no cashier is appointed. Non-group events: the event creator. ' +
      '`action` approve|reject; a rejection requires `reason`, which the ' +
      'member sees. Re-reviewing is allowed so a mistaken verdict can be ' +
      'corrected; every verdict stamps reviewedBy/reviewedAt.',
  })
  @ApiResponse({
    status: 400,
    description: 'Malformed member id, missing reason, or no cashier appointed',
  })
  @ApiResponse({ status: 403, description: 'Caller is not the reviewer' })
  @ApiResponse({
    status: 404,
    description: 'Unknown event, or no submission from that member',
  })
  reviewPayment(
    @Param('id') id: string,
    @Param('memberId') memberId: string,
    @CurrentUser() user: any,
    @Body() dto: ReviewPaymentDto,
  ) {
    return this.eventsService.reviewPayment(
      id,
      user._id.toString(),
      memberId,
      dto,
    );
  }

  // --- Group challenge -------------------------------------------------------

  @Patch(':id/proposal/review')
  @ApiOperation({
    summary: "Accept or reject a challenge event's proposal (opposing side)",
    description:
      'Owner/admin of the group that did NOT create the event — the proposer ' +
      'cannot accept their own terms. `action` accept|reject with an optional ' +
      'reason ("date change need", "color conflict", …). On reject the ' +
      'reviewer may also suggest a `locationId` and `datetime`, stored as ' +
      '`proposalRejectLocationId` / `proposalRejectDatetime`. Accept unlocks ' +
      'the normal event lifecycle; reject sends the proposer back to edit and ' +
      'POST /events/:id/proposal/resubmit.',
  })
  @ApiResponse({
    status: 400,
    description: 'Not a challenge event, or already reviewed',
  })
  @ApiResponse({
    status: 403,
    description: 'Caller is not an opposing-side admin',
  })
  reviewProposal(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: ReviewProposalDto,
  ) {
    return this.eventsService.reviewProposal(id, user._id.toString(), dto);
  }

  @Post(':id/proposal/resubmit')
  @ApiOperation({
    summary: 'Re-propose a rejected challenge event after editing it',
    description:
      "Either side's organizer. Only a REJECTED proposal can be resubmitted " +
      '— pass `date` in the body to fix the most common rejection in the ' +
      'same call, or edit anything else via PATCH /events/:id first. The ' +
      'opposing side is notified to review again.',
  })
  @ApiResponse({
    status: 400,
    description: 'Proposal is not in rejected state',
  })
  resubmitProposal(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: ResubmitProposalDto,
  ) {
    return this.eventsService.resubmitProposal(id, user._id.toString(), dto);
  }

  @Post(':id/invitation/respond')
  @ApiOperation({
    summary: 'Accept or decline your challenge-event invitation (player)',
    description:
      'Answers the invitation created by POST /events/:id/players/assign. ' +
      '`action` accept|reject with an optional reason on reject (shown to ' +
      "your side's admins). Accepting puts you on the roster and makes the " +
      'event appear in your lists; declining frees the slot.',
  })
  @ApiResponse({ status: 400, description: 'Not a challenge event' })
  @ApiResponse({ status: 404, description: 'No pending invitation' })
  respondInvitation(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: RespondInvitationDto,
  ) {
    return this.eventsService.respondInvitation(id, user._id.toString(), dto);
  }

  @Post(':id/players/assign')
  @ApiOperation({
    summary: "Invite your group's members to a challenge event (side admins)",
    description:
      'Challenge events only — self-join is closed there. The caller must be ' +
      'owner/admin of one of the two groups; every assignee must be an ' +
      "approved member of the CALLER's side, and the roster row records that " +
      'side. Assignment is an INVITATION: each player is notified and must ' +
      'accept via POST /events/:id/invitation/respond before they are on the ' +
      'roster (or see the event in their lists). No minimum or maximum squad ' +
      'size; already invited/joined players are skipped. Requires the ' +
      'proposal to be accepted first.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Not a challenge event, proposal not accepted, or an assignee is not ' +
      "a member of the caller's group",
  })
  @ApiResponse({
    status: 403,
    description: 'Caller is not an admin of either side',
  })
  assignPlayers(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: AssignPlayersDto,
  ) {
    return this.eventsService.assignPlayers(id, user._id.toString(), dto);
  }

  @Post(':id/side/ready')
  @ApiOperation({
    summary: 'Mark your side of a challenge event ready (side admins)',
    description:
      'Challenge events only, while the event is in join and the proposal ' +
      'is accepted. The caller marks THEIR OWN side (pass `groupId` only if ' +
      'you are owner/admin of both groups). Needs at least one accepted ' +
      'player on your side. Invitations on your side still unanswered are ' +
      'withdrawn (cancelled, players notified) and returned as `withdrawn`. ' +
      'When BOTH sides ' +
      'are ready the event moves join -> ready_to_play automatically and the ' +
      'two side teams are built from the roster — no manual team creation. ' +
      '`ready: false` takes it back. Inviting, accepting or unassigning a ' +
      "player on a side clears that side's ready flag. Readiness is exposed " +
      'on the event as `hostReadyAt` (groupId side) and `opponentReadyAt`.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Not a challenge event, proposal not accepted, event not in join, no ' +
      'accepted players',
  })
  @ApiResponse({
    status: 403,
    description: 'Caller is not an admin of either side',
  })
  setSideReady(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: SideReadyDto,
  ) {
    return this.eventsService.setSideReady(id, user._id.toString(), dto);
  }

  @Delete(':id/players/:userId/assign')
  @ApiOperation({
    summary: 'Unassign a player from a challenge event (organizers)',
  })
  @ApiResponse({ status: 404, description: 'That player is not assigned' })
  unassignPlayer(
    @Param('id') id: string,
    @Param('userId') targetUserId: string,
    @CurrentUser() user: any,
  ) {
    return this.eventsService.unassignPlayer(
      id,
      user._id.toString(),
      targetUserId,
    );
  }

  @Delete(':id/anonymous/:playerId')
  @ApiOperation({
    summary: 'Remove an anonymous player (organizer)',
    description:
      'The only exit an anonymous roster row has — an accountless player ' +
      'cannot authenticate a self-leave. `playerId` is the roster-row id ' +
      'returned by POST /events/:id/join-anonymous (also visible in ' +
      'GET /events/:id/players, type `anonymous`).',
  })
  @ApiResponse({ status: 404, description: 'No such anonymous player here' })
  removeAnonymous(
    @Param('id') id: string,
    @Param('playerId') playerId: string,
    @CurrentUser() user: any,
  ) {
    return this.eventsService.removeAnonymous(
      id,
      user._id.toString(),
      playerId,
    );
  }

  @Get(':id/teams')
  @ApiOperation({ summary: "The event's teams, with players populated" })
  teams(@Param('id') id: string) {
    return this.eventsService.listTeams(id);
  }

  @Patch(':id/teams/:teamId')
  @ApiOperation({
    summary: 'Assign or re-assign one team’s roster (organizer, preparation)',
    description:
      'Replaces the team’s players outright — the client shuffles locally and ' +
      'the organizer may hand-edit. Every id must be a joined player, and a ' +
      'player already in another team is refused by name. Optionally renames ' +
      'the team in the same call.',
  })
  @ApiResponse({ status: 400, description: 'Invalid roster, or wrong state' })
  @ApiResponse({ status: 404, description: 'No such team on this event' })
  assignTeamPlayers(
    @Param('id') id: string,
    @Param('teamId') teamId: string,
    @CurrentUser() user: any,
    @Body() dto: AssignTeamPlayersDto,
  ) {
    return this.eventsService.assignTeamPlayers(
      id,
      teamId,
      user._id.toString(),
      dto,
    );
  }

  @Patch(':id/teams/:teamId/members/:userId/role')
  @ApiOperation({
    summary: "Set a player's role within a team (owner/admin/captain)",
    description:
      'Roles are `player` (default) plus ONE sport-specific role: `captain` ' +
      'for football (and every non-court sport), `referee` for badminton, ' +
      'tennis and other court sports — the other one is rejected with 400. ' +
      'The player must already ' +
      'be assigned to the team — assign them with ' +
      'PATCH /events/:id/teams/:teamId first. Setting `player` clears an ' +
      'existing captaincy; the default is stored as absence, so it is not ' +
      'echoed back on team reads. A group `captain` may call this, unlike ' +
      'most team routes, since naming a captain is squad management. Roles ' +
      'are dropped automatically if the player is later removed from the team. ' +
      'A team has at most ONE captain/referee: naming a new one automatically ' +
      'demotes the current holder to `player` in the same call; their id is ' +
      'returned as `replacedUserId` (null when nobody was replaced). ' +
      '`replacedCaptainId` carries the same id for captains only.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Malformed ids, the player is not in this team, the role does not fit ' +
      "the event's sport, or the event is done",
  })
  @ApiResponse({ status: 403, description: 'Caller may not manage team roles' })
  @ApiResponse({ status: 404, description: 'Team not found for this event' })
  setTeamMemberRole(
    @Param('id') id: string,
    @Param('teamId') teamId: string,
    @Param('userId') userId: string,
    @CurrentUser() user: any,
    @Body() dto: SetTeamMemberRoleDto,
  ) {
    return this.eventsService.setTeamMemberRole(
      id,
      teamId,
      userId,
      user._id.toString(),
      dto,
    );
  }

  @Delete(':id/teams/:teamId/members/:userId/role')
  @ApiOperation({
    summary: "Remove a player's team role (owner/admin/captain)",
    description:
      'Clears any special role (`captain` or `referee`) so the player is back to the ' +
      'default `player`. Same permissions and checks as the PATCH. Idempotent: ' +
      'removing from a player with no role succeeds. Leaves the team with no ' +
      'captain; to swap captains, just PATCH the new one instead.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Malformed ids, the player is not in this team, or the event is done',
  })
  @ApiResponse({ status: 403, description: 'Caller may not manage team roles' })
  @ApiResponse({ status: 404, description: 'Team not found for this event' })
  removeTeamMemberRole(
    @Param('id') id: string,
    @Param('teamId') teamId: string,
    @Param('userId') userId: string,
    @CurrentUser() user: any,
  ) {
    return this.eventsService.removeTeamMemberRole(
      id,
      teamId,
      userId,
      user._id.toString(),
    );
  }

  @Put(':id/teams/:teamId/formation')
  @ApiOperation({
    summary: "Set a team's formation (owner/admin/creator/team captain)",
    description:
      'Sets or REPLACES the line-up in one call — no partial edits. ' +
      "`formation` is free-form ('4-4-2', '2-2', …): its numbers must match " +
      'the sizes of the non-empty position groups in defenders → midfielders ' +
      "→ forwards order (which lines map to which group is the client's " +
      'choice), and segments + goalkeeper must equal `playerCount`. Everyone ' +
      'placed must be on THIS team — `players` (user ids) or `guests` ' +
      '(roster-row ids). Array order is preserved; it IS the formation. ' +
      'GET /formations serves the suggested shapes per player count.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Layout arithmetic broken, duplicate player, someone not on the team, ' +
      'or the event is archived',
  })
  @ApiResponse({
    status: 403,
    description: 'Caller may not set this formation',
  })
  @ApiResponse({ status: 404, description: 'Event or team not found' })
  setTeamFormation(
    @Param('id') id: string,
    @Param('teamId') teamId: string,
    @CurrentUser() user: any,
    @Body() dto: SetTeamFormationDto,
  ) {
    return this.eventsService.setTeamFormation(
      id,
      user._id.toString(),
      teamId,
      dto,
    );
  }

  @Get(':id/teams/:teamId/formation')
  @ApiOperation({
    summary: "A team's formation, slots resolved to names",
    description:
      'Position arrays come back in the exact order the setter submitted. ' +
      'Each slot is `{ id, name, isGuest }` — a guest slot holds the roster ' +
      "row's id and display name, since guests have no account. 404 until a " +
      'formation has been set.',
  })
  @ApiResponse({ status: 404, description: 'Team or formation not found' })
  getTeamFormation(@Param('id') id: string, @Param('teamId') teamId: string) {
    return this.eventsService.getTeamFormation(id, teamId);
  }

  @Post(':id/matches/generate')
  @ApiOperation({
    summary: 'Regenerate the fixtures from a match duration (organizer)',
    description:
      'Takes ONLY `duration` (minutes per match) and rebuilds the fixture list ' +
      'for the teams that already exist — teams and player assignments are ' +
      'left untouched. The number of matches is ' +
      'floor((event.duration - 10) / duration) and is a hard cap, so the ' +
      'schedule always fits the total event duration (e.g. a 120-minute event ' +
      'with 10-minute matches gets 11). The double round-robin is cycled from ' +
      'the start if there is room for more, or cut short if there is less. ' +
      'Replaces any existing fixtures, including hand-added ones. Same stage ' +
      'rule as /teams/generate.',
  })
  @ApiResponse({
    status: 201,
    schema: {
      example: {
        data: {
          message: 'Matches generated successfully',
          matchCount: 11,
          matchDuration: 10,
          totalDuration: 110,
          eventDuration: 120,
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'No teams yet, match duration does not fit the event, or wrong state',
  })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  @ApiResponse({ status: 404, description: 'Event not found' })
  generateMatches(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: GenerateMatchesDto,
  ) {
    return this.eventsService.generateMatches(id, user._id.toString(), dto);
  }

  @Post(':id/matches')
  @ApiOperation({
    summary: 'Add one fixture by hand (organizer only)',
    description:
      'An escape hatch for schedules the generator cannot express — e.g. 3 ' +
      'teams in a 60-minute event fits only one match, leaving a team with no ' +
      'fixture. Appends a single match; does NOT renumber, check the double ' +
      'round-robin, or check the duration budget. Both team names must belong ' +
      'to this event. Created unplayed — score it via PATCH as usual. ' +
      'OPTIONAL `duration` (minutes): omit it and the fixture inherits the ' +
      'duration the existing ones are scheduled at; pass it for a one-off ' +
      'longer or shorter game. ' +
      'NOTE: a later /teams/generate or /shuffle replaces the whole fixture ' +
      'list, so add after generating, not before.',
  })
  @ApiResponse({
    status: 400,
    description: 'Unknown team name, a team against itself, or no teams yet',
  })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  addMatch(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: AddMatchDto,
  ) {
    return this.eventsService.addMatch(id, user._id.toString(), dto);
  }

  @Get(':id/matches')
  @ApiOperation({ summary: 'Fixture list, in match order' })
  matches(@Param('id') id: string) {
    return this.eventsService.listMatches(id);
  }

  @Patch(':id/matches/:matchNumber')
  @ApiOperation({
    summary: 'Enter or correct one fixture score',
    description:
      'Allowed while playing and after_match, so a typo can still be fixed ' +
      'after the whistle. Both scores are required; 0 is a real scoreline.',
  })
  @ApiResponse({ status: 404, description: 'No such fixture number' })
  setMatchScore(
    @Param('id') id: string,
    @Param('matchNumber', ParseIntPipe) matchNumber: number,
    @CurrentUser() user: any,
    @Body() dto: UpdateMatchScoreDto,
  ) {
    return this.eventsService.setMatchScore(
      id,
      user._id.toString(),
      matchNumber,
      dto,
    );
  }

  @Get(':id/standings')
  @ApiOperation({
    summary: 'Standings table, derived on read',
    description:
      'Win 3 / draw 1 / loss 0, ordered by points, goal difference, goals ' +
      'for, then name. Fixtures with no score are skipped as unplayed.',
  })
  standings(@Param('id') id: string) {
    return this.eventsService.standings(id);
  }

  // --- After-match (spec §4.4) --------------------------------------------

  @Post(':id/result')
  @ApiOperation({
    summary: 'Record the overall score',
    description:
      'Score only — the MVP moved to POST /events/:id/mvp and is no longer ' +
      'accepted here (sending mvpUserId is now a 400). An MVP already ' +
      'recorded is preserved when the score is posted or corrected.',
  })
  @ApiResponse({ status: 400, description: 'Wrong state, or mvpUserId sent' })
  submitResult(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: SubmitResultDto,
  ) {
    return this.eventsService.submitResult(id, user._id.toString(), dto);
  }

  @Post(':id/mvp')
  @ApiOperation({
    summary: "Record the MVP and the MVP's goal and assist counts",
    description:
      'Organizer-only, after_match only — the same window as the result. ' +
      '`userId` must be a player who joined this event. The overall score ' +
      'already on the result is preserved, so MVP and score can be submitted ' +
      'in either order.',
  })
  @ApiResponse({ status: 400, description: 'MVP did not join, or wrong state' })
  submitMvp(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: SubmitMvpDto,
  ) {
    return this.eventsService.submitMvp(id, user._id.toString(), dto);
  }

  @Get(':id/awards/mvp')
  @ApiOperation({
    summary: "The event's MVP award",
    description:
      'Group owner/admin only (either side of a challenge); on an event ' +
      'without a group, its creator. `null` when no MVP has been given yet.',
  })
  @ApiResponse({ status: 200, description: 'The MVP award, or null' })
  @ApiResponse({ status: 403, description: 'NOT_EVENT_ORGANIZER' })
  getMvpAward(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.getMvpAward(id, user._id.toString());
  }

  @Post(':id/awards/mvp')
  @ApiOperation({
    summary: 'Give the MVP award to a participant',
    description:
      'Group owner/admin only (either side of a challenge; on an event ' +
      'without a group, its creator), once the match is over (after_match or done). One MVP ' +
      'per event: the same player again only updates `note`; a different ' +
      'player is MVP_ALREADY_AWARDED — DELETE first. The player is notified ' +
      'and the award shows on their Awards tab. `result.mvpUserId` follows.',
  })
  @ApiResponse({ status: 201, description: 'The MVP award' })
  @ApiResponse({
    status: 400,
    description: 'USER_NOT_IN_EVENT or EVENT_NOT_FINISHED',
  })
  @ApiResponse({ status: 403, description: 'NOT_EVENT_ORGANIZER' })
  @ApiResponse({ status: 409, description: 'MVP_ALREADY_AWARDED' })
  awardMvp(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: GiveMvpAwardDto,
  ) {
    return this.eventsService.awardMvp(id, user._id.toString(), dto);
  }

  @Patch(':id/awards/mvp')
  @ApiOperation({
    summary: 'Give the MVP award, or update its note',
    description: 'Same rules as POST; answers 200 instead of 201.',
  })
  @ApiResponse({ status: 403, description: 'NOT_EVENT_ORGANIZER' })
  @ApiResponse({ status: 409, description: 'MVP_ALREADY_AWARDED' })
  updateMvpAward(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: GiveMvpAwardDto,
  ) {
    return this.eventsService.awardMvp(id, user._id.toString(), dto);
  }

  @Delete(':id/awards/mvp')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Take back the MVP award',
    description:
      "Group owner/admin only. Removes it from the player's Awards tab and " +
      'clears the MVP (and goal/assist) off the result; the score is kept.',
  })
  @ApiResponse({ status: 204, description: 'Taken back' })
  @ApiResponse({ status: 403, description: 'NOT_EVENT_ORGANIZER' })
  @ApiResponse({ status: 404, description: 'AWARD_NOT_FOUND' })
  async revokeMvp(@Param('id') id: string, @CurrentUser() user: any) {
    await this.eventsService.revokeMvp(id, user._id.toString());
  }

  @Post(':id/cancel')
  @ApiOperation({
    summary: 'Cancel the event, with the reason players see',
    description:
      'Organizer-only. Legal from any state up to and including `playing` ' +
      '(emergencies happen mid-match); a played match (after_match/done) can ' +
      'no longer be cancelled. Terminal: a cancelled event is frozen like a ' +
      'done one, keeps its `cancelReason`/`cancelledAt`/`cancelledBy`, drops ' +
      'out of discovery and search, but stays visible in the group tab and ' +
      "the roster's joined list — telling players is the point, and every " +
      'joined player is push-notified with the reason. Cancelling also frees ' +
      "the week's plan slot. Prefer this over DELETE once anyone has joined: " +
      'cancel keeps the record, delete makes the event vanish.',
  })
  @ApiResponse({ status: 400, description: 'Already cancelled, or played' })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  cancel(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: CancelEventDto,
  ) {
    return this.eventsService.cancel(id, user._id.toString(), dto);
  }

  @Post(':id/restore')
  @ApiOperation({
    summary: 'Undo a wrong cancellation',
    description:
      'Organizer-only, cancelled events only. Puts the event back in the ' +
      'status it held when cancelled and clears ' +
      'cancelReason/cancelledAt/cancelledBy; team chats reopen and every ' +
      'joined player is notified the event is back on. Re-checks the ' +
      "creator's weekly plan slot — if another event has taken the freed " +
      'slot since, restoring is a 400. No body.',
  })
  @ApiResponse({
    status: 400,
    description: 'Not cancelled, or the weekly plan slot is taken',
  })
  @ApiResponse({ status: 403, description: 'Caller is not the organizer' })
  restore(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.restore(id, user._id.toString());
  }

  @Post(':id/cover')
  @UseInterceptors(FileInterceptor('file', multerMemoryImageOptions))
  @ApiOperation({ summary: 'Set or replace the cover image' })
  setCover(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('File is required');
    return this.eventsService.setCover(id, user._id.toString(), file);
  }

  @Post(':id/photos')
  @UseInterceptors(FileInterceptor('file', multerMemoryImageOptions))
  @ApiOperation({ summary: 'Add an after-match photo (after_match only)' })
  addPhoto(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('File is required');
    return this.eventsService.addPhoto(id, user._id.toString(), file);
  }

  @Delete(':id/photos/:fileId')
  @ApiOperation({ summary: 'Remove an after-match photo' })
  removePhoto(
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @CurrentUser() user: any,
  ) {
    return this.eventsService.removePhoto(id, user._id.toString(), fileId);
  }

  // --- Likes (spec §4.5) --------------------------------------------------

  @Post(':id/like')
  @ApiOperation({ summary: 'Like an event (idempotent)' })
  like(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.like(id, user._id.toString());
  }

  @Delete(':id/like')
  @ApiOperation({ summary: 'Remove a like (idempotent)' })
  unlike(@Param('id') id: string, @CurrentUser() user: any) {
    return this.eventsService.unlike(id, user._id.toString());
  }
}
