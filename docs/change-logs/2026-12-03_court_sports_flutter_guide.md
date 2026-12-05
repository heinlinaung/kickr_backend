# 2026-12-03 — Court sports (badminton, padel, tennis…): Flutter integration guide

New backend routes live under **`/events/:id/racket/*`** (see `src/racket/`).
Football screens and APIs are unchanged — this guide only ADDS files to the
app, plus small switches in `detail_page.dart` that pick the court-sport
widgets when the event's sport is a court sport.

Every response is wrapped as `{ "data": … }` (use `unwrapData`). Errors come
back as `{ "message": "…" }` (use `guardApi`, which already surfaces them).

---

## 1. The flow (what calls what)

| Stage (existing status) | Screen | Call |
| --- | --- | --- |
| Joined / Preparation | Open "Setup matches" sheet | `GET  /racket/rules` (options + saved setup) |
| | Every tap on format / courts / rotation / scoring | `GET  /racket/preview?…` (debounced) |
| | "Create 10 pairs" | `PUT  /racket/setup` then `POST /racket/pairs` |
| Preparation | Pairs screen | `GET  /racket/pairs` |
| | "Shuffle" | `POST /racket/pairs` `{mode:"random"}` (or `"balanced"`) |
| | Tap a player, then another | `POST /racket/pairs/swap` |
| | "Confirm pairs" | `POST /racket/matches/generate`, then the EXISTING `PATCH /events/:id/status` → `ready_to_play` |
| Playing / After match | Schedule (rounds × courts) | `GET  /racket/schedule` |
| | Enter score | `PATCH /racket/matches/:matchNumber` `{games:[…]}` |
| | Standings | `GET  /racket/standings` |

> ⚠️ Score court-sport matches ONLY through `PATCH /racket/matches/:n`. The
> football route `PATCH /events/:id/matches/:n` does not validate race-to /
> best-of and does not create the next match in winner-stays / king.

Sports that use this flow (send them to the court widgets):
`badminton`, `padel`, `table-tennis`, `tennis`, `volleyball`, `sepak-takraw`.
Any other sport gets `400` from these routes.

---

## 2. Responses you will parse

`GET /events/:id/racket/rules`
```json
{ "data": {
  "rules": {
    "sport": "badminton",
    "formats": [ { "value": "singles", "name": "Singles", "playersPerSide": 1 },
                 { "value": "doubles", "name": "Doubles", "playersPerSide": 2 } ],
    "raceToOptions": [ { "raceTo": 11, "cap": 15, "minutesPerGame": 5 },
                       { "raceTo": 15, "cap": 21, "minutesPerGame": 7 },
                       { "raceTo": 21, "cap": 30, "minutesPerGame": 10 } ],
    "defaultRaceTo": 21, "bestOfOptions": [1, 3], "defaultBestOf": 1,
    "winBy": 2, "changeoverMinutes": 2, "maxCourts": 5,
    "rotationModes": ["round_robin", "winner_stays", "king_of_court"],
    "gameLabel": "game"
  },
  "setup": null
} }
```

`GET /racket/preview?format=doubles&courtCount=3&rotationMode=round_robin&raceTo=21&bestOf=1`
(also returned as `preview` by `PUT /racket/setup`)
```json
{ "data": {
  "format": "doubles", "playersPerSide": 2, "courtCount": 3,
  "rotationMode": "round_robin", "raceTo": 21, "bestOf": 1, "matchMinutes": 12,
  "players": 20, "pairs": 10, "unpairedPlayers": 0,
  "activeCourts": 3, "playingAtOnce": 12,
  "matches": 45, "rounds": 15, "totalMinutes": 180,
  "eventDuration": 90, "fitsEventDuration": false
} }
```

`GET /racket/pairs` (also returned by `POST /racket/pairs` and `/pairs/swap`)
```json
{ "data": {
  "pairs": [ { "_id": "…", "name": "Pair A", "size": 2, "level": 3.4,
               "players": [ { "id": "…", "kind": "user", "name": "Test04", "rating": 4.2 },
                            { "id": "…", "kind": "guest", "name": "Ko Ko", "rating": null } ] } ],
  "unassigned": [ { "id": "…", "kind": "user", "name": "Test21", "rating": null } ]
} }
```

`GET /racket/schedule`
```json
{ "data": {
  "setup": { "…": "same as preview's setup fields" },
  "waiting": ["Pair G", "Pair H"],
  "rounds": [ { "round": 1, "matches": [
    { "matchNumber": 1, "round": 1, "court": 1, "teamA": "Pair A", "teamB": "Pair B",
      "scoreA": 2, "scoreB": 1, "winner": "Pair A", "duration": 12,
      "games": [ { "a": 21, "b": 18 }, { "a": 19, "b": 21 }, { "a": 21, "b": 15 } ] } ] } ]
} }
```

`PATCH /racket/matches/3` body `{ "games": [ { "a": 21, "b": 18 } ] }`
```json
{ "data": { "match": { "…": "the scored match" }, "next": [ { "…": "matches created by this result" } ] } }
```
`400` = invalid score (message says why, e.g. *"Game 1 (21-20): after deuce a
game is won by two clear points (or 30-29)"*). `409` = the winner can no
longer change because the next match was already built from it.

`GET /racket/standings`
```json
{ "data": { "rotationMode": "round_robin", "standings": [
  { "team": "Pair A", "played": 3, "won": 3, "lost": 0, "gamesWon": 3, "gamesLost": 0,
    "gameDifference": 3, "pointsFor": 63, "pointsAgainst": 40, "pointDifference": 23,
    "currentCourt": 1 } ] } }
```
`currentCourt` is only present for `king_of_court`.

---

## 3. Files to add / change in the app

```
lib/core/network/api_endpoints.dart                         (edit: + 9 helpers)
lib/features/event/racket/
  data/datasource/racket_remote_datasource.dart              (new)
  data/models/racket_models.dart                             (new)
  data/repositories/racket_repository_impl.dart              (new)
  domain/entities/racket.dart                                (new)
  domain/repositories/racket_repository.dart                 (new)
  presentation/cubit/racket_setup_cubit.dart (+ state)       (new)
  presentation/cubit/racket_play_cubit.dart  (+ state)       (new)
  presentation/widgets/racket_setup_sheet.dart               (new)
  presentation/widgets/racket_pairs_grid.dart                (new)
  presentation/widgets/racket_schedule_view.dart             (new)
  presentation/widgets/racket_score_dialog.dart              (new)
  presentation/widgets/racket_standings_table.dart           (new)
  racket_injection.dart                                      (new)
lib/injection_container.dart                                 (edit: initRacket(sl))
lib/features/event/detail/presentation/pages/detail_page.dart (edit: switch widgets)
```

### 3.1 `api_endpoints.dart` — add inside `ApiEndpoints`

```dart
  // --- Court sports (badminton, padel, tennis…) ---------------------------
  static String racketRules(String id) => '/events/$id/racket/rules';
  static String racketPreview(String id) => '/events/$id/racket/preview';
  static String racketSetup(String id) => '/events/$id/racket/setup';
  static String racketPairs(String id) => '/events/$id/racket/pairs';
  static String racketPairsSwap(String id) => '/events/$id/racket/pairs/swap';
  static String racketMatchesGenerate(String id) =>
      '/events/$id/racket/matches/generate';
  static String racketSchedule(String id) => '/events/$id/racket/schedule';
  static String racketMatch(String id, int matchNumber) =>
      '/events/$id/racket/matches/$matchNumber';
  static String racketStandings(String id) => '/events/$id/racket/standings';
```

### 3.2 `domain/entities/racket.dart`

```dart
import 'package:equatable/equatable.dart';

/// Sports that use the /racket endpoints. Keep in step with the backend's
/// `src/racket/racket.rules.ts`.
const kCourtSports = {
  'badminton', 'padel', 'table-tennis', 'tennis', 'volleyball', 'sepak-takraw',
};

bool isCourtSport(String? sport) =>
    kCourtSports.contains((sport ?? '').toLowerCase());

enum RotationMode {
  roundRobin('round_robin'),
  winnerStays('winner_stays'),
  kingOfCourt('king_of_court');

  const RotationMode(this.api);
  final String api;

  static RotationMode fromApi(String? v) => RotationMode.values.firstWhere(
    (m) => m.api == v,
    orElse: () => RotationMode.roundRobin,
  );
}

class RacketFormat extends Equatable {
  final String value;
  final String name;
  final int playersPerSide;
  const RacketFormat(this.value, this.name, this.playersPerSide);
  @override
  List<Object?> get props => [value, name, playersPerSide];
}

class RaceToOption extends Equatable {
  final int raceTo;
  final int? cap;
  const RaceToOption(this.raceTo, this.cap);
  @override
  List<Object?> get props => [raceTo, cap];
}

class RacketRules extends Equatable {
  final String sport;
  final List<RacketFormat> formats;
  final List<RaceToOption> raceToOptions;
  final int defaultRaceTo;
  final List<int> bestOfOptions;
  final int defaultBestOf;
  final int maxCourts;
  final List<RotationMode> rotationModes;
  final String gameLabel; // "game" or "set"

  const RacketRules({
    required this.sport,
    required this.formats,
    required this.raceToOptions,
    required this.defaultRaceTo,
    required this.bestOfOptions,
    required this.defaultBestOf,
    required this.maxCourts,
    required this.rotationModes,
    required this.gameLabel,
  });

  @override
  List<Object?> get props => [sport, formats, raceToOptions, bestOfOptions, maxCourts];
}

/// What the organizer picked on the setup sheet.
class RacketSetup extends Equatable {
  final String format;
  final int courtCount;
  final RotationMode rotationMode;
  final int raceTo;
  final int bestOf;
  final int? matchMinutes; // filled by the server

  const RacketSetup({
    required this.format,
    required this.courtCount,
    required this.rotationMode,
    required this.raceTo,
    required this.bestOf,
    this.matchMinutes,
  });

  RacketSetup copyWith({
    String? format,
    int? courtCount,
    RotationMode? rotationMode,
    int? raceTo,
    int? bestOf,
  }) => RacketSetup(
    format: format ?? this.format,
    courtCount: courtCount ?? this.courtCount,
    rotationMode: rotationMode ?? this.rotationMode,
    raceTo: raceTo ?? this.raceTo,
    bestOf: bestOf ?? this.bestOf,
  );

  Map<String, dynamic> toJson() => {
    'format': format,
    'courtCount': courtCount,
    'rotationMode': rotationMode.api,
    'raceTo': raceTo,
    'bestOf': bestOf,
  };

  @override
  List<Object?> get props => [format, courtCount, rotationMode, raceTo, bestOf];
}

/// The footer: "10 pairs · 45 matches · about 3h 0m".
class RacketPreview extends Equatable {
  final int players;
  final int pairs;
  final int unpairedPlayers;
  final int playingAtOnce;
  final int matches;
  final int rounds;
  final int totalMinutes;
  final bool fitsEventDuration;

  const RacketPreview({
    required this.players,
    required this.pairs,
    required this.unpairedPlayers,
    required this.playingAtOnce,
    required this.matches,
    required this.rounds,
    required this.totalMinutes,
    required this.fitsEventDuration,
  });

  String get durationLabel =>
      '${totalMinutes ~/ 60}h ${(totalMinutes % 60).toString()}m';

  @override
  List<Object?> get props => [players, pairs, matches, rounds, totalMinutes];
}

class RacketPlayer extends Equatable {
  final String id;
  final bool isGuest;
  final String name;
  final double? rating;
  const RacketPlayer(this.id, this.isGuest, this.name, this.rating);
  @override
  List<Object?> get props => [id, isGuest, name, rating];
}

class RacketPair extends Equatable {
  final String id;
  final String name;
  final int size;
  final double level;
  final List<RacketPlayer> players;
  const RacketPair(this.id, this.name, this.size, this.level, this.players);

  /// 1-3 bars for the card, from a 0-5 level.
  int get levelBars => level >= 3.7 ? 3 : (level >= 2.4 ? 2 : 1);

  @override
  List<Object?> get props => [id, name, size, level, players];
}

class RacketPairs extends Equatable {
  final List<RacketPair> pairs;
  final List<RacketPlayer> unassigned;
  const RacketPairs(this.pairs, this.unassigned);
  @override
  List<Object?> get props => [pairs, unassigned];
}

class GameScore extends Equatable {
  final int a;
  final int b;
  const GameScore(this.a, this.b);
  Map<String, dynamic> toJson() => {'a': a, 'b': b};
  @override
  List<Object?> get props => [a, b];
}

class RacketMatch extends Equatable {
  final int matchNumber;
  final int round;
  final int court;
  final String teamA;
  final String teamB;
  final int? scoreA; // games won
  final int? scoreB;
  final String? winner;
  final List<GameScore> games;
  final int durationMinutes;

  const RacketMatch({
    required this.matchNumber,
    required this.round,
    required this.court,
    required this.teamA,
    required this.teamB,
    this.scoreA,
    this.scoreB,
    this.winner,
    this.games = const [],
    required this.durationMinutes,
  });

  bool get played => winner != null;

  /// "21-18 19-21 21-15"
  String get gamesLabel => games.map((g) => '${g.a}-${g.b}').join('  ');

  @override
  List<Object?> get props => [matchNumber, round, court, teamA, teamB, scoreA, scoreB, winner, games];
}

class RacketRound extends Equatable {
  final int round;
  final List<RacketMatch> matches;
  const RacketRound(this.round, this.matches);
  @override
  List<Object?> get props => [round, matches];
}

class RacketSchedule extends Equatable {
  final List<RacketRound> rounds;
  final List<String> waiting;
  const RacketSchedule(this.rounds, this.waiting);
  @override
  List<Object?> get props => [rounds, waiting];
}

class RacketStanding extends Equatable {
  final String team;
  final int played;
  final int won;
  final int lost;
  final int gameDifference;
  final int pointDifference;
  final int? currentCourt;
  const RacketStanding({
    required this.team,
    required this.played,
    required this.won,
    required this.lost,
    required this.gameDifference,
    required this.pointDifference,
    this.currentCourt,
  });
  @override
  List<Object?> get props => [team, played, won, lost, gameDifference, pointDifference, currentCourt];
}
```

### 3.3 `data/models/racket_models.dart` — JSON → entities

```dart
import 'package:kickr/features/event/racket/domain/entities/racket.dart';

int _i(dynamic v, [int fallback = 0]) => (v as num?)?.toInt() ?? fallback;
double? _d(dynamic v) => (v as num?)?.toDouble();
List<Map<String, dynamic>> _list(dynamic v) => (v as List? ?? const [])
    .whereType<Map>()
    .map((e) => e.cast<String, dynamic>())
    .toList();

class RacketModels {
  RacketModels._();

  static RacketRules rules(Map<String, dynamic> j) => RacketRules(
    sport: '${j['sport']}',
    formats: _list(j['formats'])
        .map((f) => RacketFormat('${f['value']}', '${f['name']}', _i(f['playersPerSide'], 1)))
        .toList(),
    raceToOptions: _list(j['raceToOptions'])
        .map((o) => RaceToOption(_i(o['raceTo']), (o['cap'] as num?)?.toInt()))
        .toList(),
    defaultRaceTo: _i(j['defaultRaceTo'], 21),
    bestOfOptions: (j['bestOfOptions'] as List? ?? const [1]).map((e) => _i(e, 1)).toList(),
    defaultBestOf: _i(j['defaultBestOf'], 1),
    maxCourts: _i(j['maxCourts'], 5),
    rotationModes: (j['rotationModes'] as List? ?? const [])
        .map((e) => RotationMode.fromApi('$e'))
        .toList(),
    gameLabel: '${j['gameLabel'] ?? 'game'}',
  );

  static RacketSetup? setup(dynamic j) {
    if (j is! Map) return null;
    return RacketSetup(
      format: '${j['format']}',
      courtCount: _i(j['courtCount'], 1),
      rotationMode: RotationMode.fromApi(j['rotationMode']?.toString()),
      raceTo: _i(j['raceTo'], 21),
      bestOf: _i(j['bestOf'], 1),
      matchMinutes: (j['matchMinutes'] as num?)?.toInt(),
    );
  }

  static RacketPreview preview(Map<String, dynamic> j) => RacketPreview(
    players: _i(j['players']),
    pairs: _i(j['pairs']),
    unpairedPlayers: _i(j['unpairedPlayers']),
    playingAtOnce: _i(j['playingAtOnce']),
    matches: _i(j['matches']),
    rounds: _i(j['rounds']),
    totalMinutes: _i(j['totalMinutes']),
    fitsEventDuration: j['fitsEventDuration'] == true,
  );

  static RacketPlayer player(Map<String, dynamic> j) =>
      RacketPlayer('${j['id']}', j['kind'] == 'guest', '${j['name'] ?? ''}', _d(j['rating']));

  static RacketPairs pairs(Map<String, dynamic> j) => RacketPairs(
    _list(j['pairs'])
        .map((p) => RacketPair(
              '${p['_id']}',
              '${p['name']}',
              _i(p['size'], 2),
              _d(p['level']) ?? 0,
              _list(p['players']).map(player).toList(),
            ))
        .toList(),
    _list(j['unassigned']).map(player).toList(),
  );

  static RacketMatch match(Map<String, dynamic> j) => RacketMatch(
    matchNumber: _i(j['matchNumber']),
    round: _i(j['round'], 1),
    court: _i(j['court'], 1),
    teamA: '${j['teamA']}',
    teamB: '${j['teamB']}',
    scoreA: (j['scoreA'] as num?)?.toInt(),
    scoreB: (j['scoreB'] as num?)?.toInt(),
    winner: j['winner']?.toString(),
    games: _list(j['games']).map((g) => GameScore(_i(g['a']), _i(g['b']))).toList(),
    durationMinutes: _i(j['duration']),
  );

  static RacketSchedule schedule(Map<String, dynamic> j) => RacketSchedule(
    _list(j['rounds'])
        .map((r) => RacketRound(_i(r['round']), _list(r['matches']).map(match).toList()))
        .toList(),
    (j['waiting'] as List? ?? const []).map((e) => '$e').toList(),
  );

  static RacketStanding standing(Map<String, dynamic> j) => RacketStanding(
    team: '${j['team']}',
    played: _i(j['played']),
    won: _i(j['won']),
    lost: _i(j['lost']),
    gameDifference: _i(j['gameDifference']),
    pointDifference: _i(j['pointDifference']),
    currentCourt: (j['currentCourt'] as num?)?.toInt(),
  );
}
```

### 3.4 `data/datasource/racket_remote_datasource.dart`

```dart
import 'package:dio/dio.dart';
import 'package:kickr/core/network/api_endpoints.dart';
import 'package:kickr/core/network/api_error.dart';
import 'package:kickr/features/event/racket/data/models/racket_models.dart';
import 'package:kickr/features/event/racket/domain/entities/racket.dart';

class RacketRemoteDataSource {
  final Dio dio;
  RacketRemoteDataSource(this.dio);

  Map<String, dynamic> _map(dynamic body) =>
      (unwrapData(body) as Map).cast<String, dynamic>();

  Future<(RacketRules, RacketSetup?)> getRules(String eventId) =>
      guardApi('Failed to load match options', () async {
        final res = await dio.get(ApiEndpoints.racketRules(eventId));
        final data = _map(res.data);
        return (
          RacketModels.rules((data['rules'] as Map).cast<String, dynamic>()),
          RacketModels.setup(data['setup']),
        );
      });

  Future<RacketPreview> preview(String eventId, RacketSetup setup) =>
      guardApi('Failed to calculate matches', () async {
        final res = await dio.get(
          ApiEndpoints.racketPreview(eventId),
          queryParameters: setup.toJson(),
        );
        return RacketModels.preview(_map(res.data));
      });

  Future<RacketPreview> saveSetup(String eventId, RacketSetup setup) =>
      guardApi('Failed to save match setup', () async {
        final res = await dio.put(ApiEndpoints.racketSetup(eventId), data: setup.toJson());
        return RacketModels.preview(
          (_map(res.data)['preview'] as Map).cast<String, dynamic>(),
        );
      });

  Future<RacketPairs> getPairs(String eventId) =>
      guardApi('Failed to load pairs', () async {
        final res = await dio.get(ApiEndpoints.racketPairs(eventId));
        return RacketModels.pairs(_map(res.data));
      });

  /// [balanced] = "balanced by level"; false = plain shuffle.
  Future<RacketPairs> createPairs(String eventId, {bool balanced = true}) =>
      guardApi('Failed to create pairs', () async {
        final res = await dio.post(
          ApiEndpoints.racketPairs(eventId),
          data: {'mode': balanced ? 'balanced' : 'random'},
        );
        return RacketModels.pairs(_map(res.data));
      });

  Future<RacketPairs> swap(String eventId, String playerA, String playerB) =>
      guardApi('Failed to swap players', () async {
        final res = await dio.post(
          ApiEndpoints.racketPairsSwap(eventId),
          data: {'playerA': playerA, 'playerB': playerB},
        );
        return RacketModels.pairs(_map(res.data));
      });

  Future<int> generateMatches(String eventId) =>
      guardApi('Failed to create matches', () async {
        final res = await dio.post(ApiEndpoints.racketMatchesGenerate(eventId));
        return (_map(res.data)['matchCount'] as num?)?.toInt() ?? 0;
      });

  Future<RacketSchedule> getSchedule(String eventId) =>
      guardApi('Failed to load matches', () async {
        final res = await dio.get(ApiEndpoints.racketSchedule(eventId));
        return RacketModels.schedule(_map(res.data));
      });

  /// Returns the scored match and any matches the result created.
  Future<(RacketMatch, List<RacketMatch>)> score(
    String eventId,
    int matchNumber,
    List<GameScore> games,
  ) =>
      guardApi('Failed to save score', () async {
        final res = await dio.patch(
          ApiEndpoints.racketMatch(eventId, matchNumber),
          data: {'games': games.map((g) => g.toJson()).toList()},
        );
        final data = _map(res.data);
        return (
          RacketModels.match((data['match'] as Map).cast<String, dynamic>()),
          (data['next'] as List? ?? const [])
              .whereType<Map>()
              .map((m) => RacketModels.match(m.cast<String, dynamic>()))
              .toList(),
        );
      });

  Future<List<RacketStanding>> getStandings(String eventId) =>
      guardApi('Failed to load standings', () async {
        final res = await dio.get(ApiEndpoints.racketStandings(eventId));
        return (_map(res.data)['standings'] as List? ?? const [])
            .whereType<Map>()
            .map((s) => RacketModels.standing(s.cast<String, dynamic>()))
            .toList();
      });
}
```

### 3.5 Repository (same pattern as `EventDetailRepository`)

`domain/repositories/racket_repository.dart`
```dart
import 'package:kickr/features/event/racket/domain/entities/racket.dart';

abstract class RacketRepository {
  Future<(RacketRules, RacketSetup?)> getRules(String eventId);
  Future<RacketPreview> preview(String eventId, RacketSetup setup);
  Future<RacketPreview> saveSetup(String eventId, RacketSetup setup);
  Future<RacketPairs> getPairs(String eventId);
  Future<RacketPairs> createPairs(String eventId, {bool balanced = true});
  Future<RacketPairs> swap(String eventId, String playerA, String playerB);
  Future<int> generateMatches(String eventId);
  Future<RacketSchedule> getSchedule(String eventId);
  Future<(RacketMatch, List<RacketMatch>)> score(String eventId, int matchNumber, List<GameScore> games);
  Future<List<RacketStanding>> getStandings(String eventId);
}
```

`data/repositories/racket_repository_impl.dart` — each method is a one-line
delegate to `RacketRemoteDataSource` (exactly like
`EventDetailRepositoryImpl.generateMatches`). If you keep the one-use-case-per-
call convention, add `GetRacketRulesUseCase`, `SaveRacketSetupUseCase`, … the
same way as `GenerateMatchesUseCase`; the cubits below call the repository
directly to keep this guide short.

### 3.6 `racket_injection.dart` + `injection_container.dart`

```dart
import 'package:get_it/get_it.dart';
import 'package:kickr/features/event/racket/data/datasource/racket_remote_datasource.dart';
import 'package:kickr/features/event/racket/data/repositories/racket_repository_impl.dart';
import 'package:kickr/features/event/racket/domain/repositories/racket_repository.dart';
import 'package:kickr/features/event/racket/presentation/cubit/racket_play_cubit.dart';
import 'package:kickr/features/event/racket/presentation/cubit/racket_setup_cubit.dart';

void initRacket(GetIt sl) {
  sl.registerLazySingleton(() => RacketRemoteDataSource(sl()));
  sl.registerLazySingleton<RacketRepository>(() => RacketRepositoryImpl(sl()));
  sl.registerFactoryParam<RacketSetupCubit, String, void>(
    (eventId, _) => RacketSetupCubit(eventId, sl()),
  );
  sl.registerFactoryParam<RacketPlayCubit, String, void>(
    (eventId, _) => RacketPlayCubit(eventId, sl()),
  );
}
```
In `injection_container.dart`, next to `initDetail(sl);` add `initRacket(sl);`.

### 3.7 `presentation/cubit/racket_setup_cubit.dart` — setup sheet + pairs

```dart
import 'dart:async';
import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:kickr/features/event/racket/domain/entities/racket.dart';
import 'package:kickr/features/event/racket/domain/repositories/racket_repository.dart';

class RacketSetupState extends Equatable {
  final RacketRules? rules;
  final RacketSetup? setup;      // the draft on the sheet
  final RacketPreview? preview;  // the footer
  final RacketPairs? pairs;
  final String? selectedPlayerId; // first tap of "tap two to swap"
  final bool busy;
  final String? error;

  const RacketSetupState({
    this.rules, this.setup, this.preview, this.pairs,
    this.selectedPlayerId, this.busy = false, this.error,
  });

  RacketSetupState copyWith({
    RacketRules? rules, RacketSetup? setup, RacketPreview? preview,
    RacketPairs? pairs, String? selectedPlayerId, bool clearSelection = false,
    bool? busy, String? error,
  }) => RacketSetupState(
    rules: rules ?? this.rules,
    setup: setup ?? this.setup,
    preview: preview ?? this.preview,
    pairs: pairs ?? this.pairs,
    selectedPlayerId: clearSelection ? null : (selectedPlayerId ?? this.selectedPlayerId),
    busy: busy ?? this.busy,
    error: error, // cleared unless passed
  );

  @override
  List<Object?> get props => [rules, setup, preview, pairs, selectedPlayerId, busy, error];
}

class RacketSetupCubit extends Cubit<RacketSetupState> {
  final String eventId;
  final RacketRepository repo;
  Timer? _debounce;

  RacketSetupCubit(this.eventId, this.repo) : super(const RacketSetupState());

  /// Opens the sheet: options + saved setup (or sport defaults) + footer.
  Future<void> load() async {
    emit(state.copyWith(busy: true));
    try {
      final (rules, saved) = await repo.getRules(eventId);
      final setup = saved ??
          RacketSetup(
            format: rules.formats.last.value,
            courtCount: 1,
            rotationMode: RotationMode.roundRobin,
            raceTo: rules.defaultRaceTo,
            bestOf: rules.defaultBestOf,
          );
      emit(state.copyWith(rules: rules, setup: setup, busy: false));
      _refreshPreview();
      if (saved != null) loadPairs();
    } catch (e) {
      emit(state.copyWith(busy: false, error: _msg(e)));
    }
  }

  // Each control on the sheet calls one of these.
  void setFormat(String v) => _update(state.setup!.copyWith(format: v));
  void setCourts(int v) => _update(state.setup!.copyWith(courtCount: v));
  void setRotation(RotationMode v) => _update(state.setup!.copyWith(rotationMode: v));
  void setRaceTo(int v) => _update(state.setup!.copyWith(raceTo: v));
  void setBestOf(int v) => _update(state.setup!.copyWith(bestOf: v));

  void _update(RacketSetup setup) {
    emit(state.copyWith(setup: setup));
    _refreshPreview();
  }

  /// Debounced so rapid taps send one request.
  void _refreshPreview() {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () async {
      try {
        final preview = await repo.preview(eventId, state.setup!);
        if (!isClosed) emit(state.copyWith(preview: preview));
      } catch (_) {/* keep the old footer */}
    });
  }

  /// "Create N pairs": save the setup, then build balanced pairs.
  Future<bool> saveAndCreatePairs() async {
    emit(state.copyWith(busy: true));
    try {
      final preview = await repo.saveSetup(eventId, state.setup!);
      final pairs = await repo.createPairs(eventId, balanced: true);
      emit(state.copyWith(preview: preview, pairs: pairs, busy: false));
      return true;
    } catch (e) {
      emit(state.copyWith(busy: false, error: _msg(e)));
      return false;
    }
  }

  Future<void> loadPairs() async {
    try {
      emit(state.copyWith(pairs: await repo.getPairs(eventId)));
    } catch (e) {
      emit(state.copyWith(error: _msg(e)));
    }
  }

  /// The ✨ button = balanced, "Shuffle" = random.
  Future<void> reshuffle({required bool balanced}) async {
    emit(state.copyWith(busy: true, clearSelection: true));
    try {
      final pairs = await repo.createPairs(eventId, balanced: balanced);
      emit(state.copyWith(pairs: pairs, busy: false));
    } catch (e) {
      emit(state.copyWith(busy: false, error: _msg(e)));
    }
  }

  /// "Tap a player, then another, to swap them."
  Future<void> tapPlayer(String playerId) async {
    final first = state.selectedPlayerId;
    if (first == null) return emit(state.copyWith(selectedPlayerId: playerId));
    if (first == playerId) return emit(state.copyWith(clearSelection: true));
    emit(state.copyWith(busy: true, clearSelection: true));
    try {
      final pairs = await repo.swap(eventId, first, playerId);
      emit(state.copyWith(pairs: pairs, busy: false));
    } catch (e) {
      emit(state.copyWith(busy: false, error: _msg(e)));
    }
  }

  /// "Confirm pairs": build the matches. The page then moves the event to
  /// Ready with the EXISTING status call (EventDetailCubit).
  Future<bool> confirmPairs() async {
    emit(state.copyWith(busy: true));
    try {
      await repo.generateMatches(eventId);
      emit(state.copyWith(busy: false));
      return true;
    } catch (e) {
      emit(state.copyWith(busy: false, error: _msg(e)));
      return false;
    }
  }

  String _msg(Object e) => e.toString().replaceFirst('Exception: ', '');

  @override
  Future<void> close() {
    _debounce?.cancel();
    return super.close();
  }
}
```

### 3.8 `presentation/cubit/racket_play_cubit.dart` — schedule, scores, standings

```dart
import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:kickr/features/event/racket/domain/entities/racket.dart';
import 'package:kickr/features/event/racket/domain/repositories/racket_repository.dart';

class RacketPlayState extends Equatable {
  final RacketSchedule? schedule;
  final List<RacketStanding> standings;
  final int? savingMatch;
  final String? error;
  const RacketPlayState({this.schedule, this.standings = const [], this.savingMatch, this.error});
  @override
  List<Object?> get props => [schedule, standings, savingMatch, error];
}

class RacketPlayCubit extends Cubit<RacketPlayState> {
  final String eventId;
  final RacketRepository repo;
  RacketPlayCubit(this.eventId, this.repo) : super(const RacketPlayState());

  Future<void> load() async {
    try {
      final results = await Future.wait([
        repo.getSchedule(eventId),
        repo.getStandings(eventId),
      ]);
      emit(RacketPlayState(
        schedule: results[0] as RacketSchedule,
        standings: results[1] as List<RacketStanding>,
      ));
    } catch (e) {
      emit(RacketPlayState(schedule: state.schedule, standings: state.standings, error: '$e'));
    }
  }

  /// Returns null on success, or the server's message (shown under the
  /// score fields — e.g. "Game 1 (21-20): after deuce…").
  Future<String?> saveScore(int matchNumber, List<GameScore> games) async {
    emit(RacketPlayState(schedule: state.schedule, standings: state.standings, savingMatch: matchNumber));
    try {
      await repo.score(eventId, matchNumber, games);
      await load(); // winner-stays / king may have created new matches
      return null;
    } catch (e) {
      emit(RacketPlayState(schedule: state.schedule, standings: state.standings));
      return e.toString().replaceFirst('Exception: ', '');
    }
  }
}
```

### 3.9 Widgets (match the reference design)

**`racket_setup_sheet.dart`** — the "Setup matches" bottom sheet
```dart
BlocBuilder<RacketSetupCubit, RacketSetupState>(builder: (context, s) {
  final cubit = context.read<RacketSetupCubit>();
  final rules = s.rules, setup = s.setup, p = s.preview;
  if (rules == null || setup == null) return const Center(child: CircularProgressIndicator());
  return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
    const Text('Format'),
    SegmentedButton<String>(
      segments: [for (final f in rules.formats)
        ButtonSegment(value: f.value, label: Text('${f.name} ${f.playersPerSide}v${f.playersPerSide}'))],
      selected: {setup.format},
      onSelectionChanged: (v) => cubit.setFormat(v.first),
    ),
    Row(children: [const Text('Courts'), const Spacer(),
      if (p != null) Text('${p.playingAtOnce} playing at once')]),
    Wrap(spacing: 8, children: [for (var c = 1; c <= rules.maxCourts; c++)
      ChoiceChip(label: Text('$c'), selected: setup.courtCount == c,
                 onSelected: (_) => cubit.setCourts(c))]),
    const Text('Rotation'),
    for (final m in rules.rotationModes)
      RadioListTile<RotationMode>(
        value: m, groupValue: setup.rotationMode,
        onChanged: (v) => cubit.setRotation(v!),
        title: Text(switch (m) {
          RotationMode.roundRobin => 'Round robin',
          RotationMode.winnerStays => 'Winner stays on',
          RotationMode.kingOfCourt => 'King of the court',
        }),
        subtitle: Text(switch (m) {
          RotationMode.roundRobin => 'Every pair plays every other once',
          RotationMode.winnerStays => 'Winners keep the court, next in queue challenges',
          RotationMode.kingOfCourt => 'Court 1 is top — win to move up, lose to move down',
        }),
      ),
    const Text('Scoring'),
    Wrap(spacing: 8, children: [
      for (final o in rules.raceToOptions)
        ChoiceChip(label: Text('Race to ${o.raceTo}'), selected: setup.raceTo == o.raceTo,
                   onSelected: (_) => cubit.setRaceTo(o.raceTo)),
      for (final b in rules.bestOfOptions)
        ChoiceChip(label: Text(b == 1 ? '1 ${rules.gameLabel}' : 'Best of $b'),
                   selected: setup.bestOf == b, onSelected: (_) => cubit.setBestOf(b)),
    ]),
    if (p != null)
      Text('${p.pairs} pairs · ${p.matches} matches · about ${p.durationLabel}'
           '${p.fitsEventDuration ? '' : ' (longer than the event)'}'),
    FilledButton(
      onPressed: s.busy || (p?.pairs ?? 0) < 2 ? null : () async {
        if (await cubit.saveAndCreatePairs() && context.mounted) {
          Navigator.pop(context); // show the pairs grid
        }
      },
      child: Text('Create ${p?.pairs ?? 0} ${setup.format == 'singles' ? 'players' : 'pairs'}'),
    ),
  ]);
});
```

**`racket_pairs_grid.dart`** — the pairs screen
- `GridView` of `state.pairs!.pairs`, 2 columns. Each card: `pair.name`,
  `pair.levelBars` bars, then each player row (avatar initials + name).
- Highlight the row whose `player.id == state.selectedPlayerId`.
- `onTap: () => cubit.tapPlayer(player.id)` on every player row — also on
  rows of `state.pairs!.unassigned` (shown under the grid as "Not paired"),
  so a benched player can be swapped in.
- Header: "Pairs {n} · balanced by level", ✨ → `cubit.reshuffle(balanced: true)`,
  "Shuffle" → `cubit.reshuffle(balanced: false)`.
- "Confirm pairs":
  ```dart
  if (await cubit.confirmPairs()) {
    await detailCubit.updateStatus(...ready_to_play...); // existing call
  }
  ```

**`racket_schedule_view.dart`** — replaces `MatchesTab` for court sports
- `BlocProvider(create: (_) => sl<RacketPlayCubit>(param1: eventId)..load())`
- For each `schedule.rounds`: header "Round {round}", then one row per match:
  `Court {court}  ·  {teamA}  {scoreA}–{scoreB}  {teamB}` and `match.gamesLabel`
  underneath when played. Winner in bold.
- Under the list, for winner-stays / king: "Waiting: {schedule.waiting.join(', ')}".
- Tap a match (organizer/referee, status playing/after_match) → score dialog.

**`racket_score_dialog.dart`** — one row per game
```dart
// rows = bestOf (1 or 3 …); each row has two number fields (A, B).
// "Save" builds the list from the rows that are filled:
final games = <GameScore>[
  for (final row in rows)
    if (row.a.text.isNotEmpty && row.b.text.isNotEmpty)
      GameScore(int.parse(row.a.text), int.parse(row.b.text)),
];
final error = await playCubit.saveScore(match.matchNumber, games);
if (error == null) { Navigator.pop(context); } else { setState(() => _error = error); }
```
Show `_error` in red under the fields — the server explains exactly what is
wrong (e.g. "The match is not finished: a side needs 2 game(s) to win").
Prefill rows from `match.games` when correcting a score.

**`racket_standings_table.dart`** — replaces `MatchStandingsTable`
Columns: `#  Pair  P  W  L  +/- games  +/- points` and, for king of the
court, a `Court` column from `currentCourt`. No draws column.

### 3.10 `detail_page.dart` — switch widgets by sport

```dart
import 'package:kickr/features/event/racket/domain/entities/racket.dart';
...
final courtSport = isCourtSport(state.event?.category);
```
- `if (view.showTeam)` → `courtSport ? RacketPairsGrid(eventId: …) : BuildTeamTab(…)`.
  In Preparation with no pairs yet, show a "Setup matches" button that opens
  `RacketSetupSheet` (`showModalBottomSheet` +
  `BlocProvider(create: (_) => sl<RacketSetupCubit>(param1: eventId)..load())`).
- `if (view.showMatches)` → `courtSport ? RacketScheduleView(…) : MatchesTab(…)`.
- `if (view.showStandings)` → `courtSport ? RacketStandingsTable(…) : MatchStandingsTable(…)`.
- Header subtitle: when `setup != null`, show `"Doubles · 3 courts"`
  (`'${format} · ${setup.courtCount} courts'`).

Everything else on the detail page (join, payments, chat, MVP, photos,
status stepper) stays as it is.

### 3.11 Court referees (added 2026-12-04)

- `PUT /events/:id/racket/setup` takes two optional fields:
  `useReferees: bool` and `courtReferees: [{ court: int, userId }]`.
  Omitting either keeps the saved value. Turning `useReferees` off clears
  the list. Each court can have at most one referee, courts must be
  `1..courtCount`, and a referee must be a registered player who has joined
  the event (not a guest).
- Both fields come back inside `setup` on `GET …/racket/rules`, `GET
  …/racket/schedule` and the setup save.
- "Change referee" (owner/admin, allowed while games run):
  `PATCH /events/:id/racket/courts/:court/referee` with `{ "userId": "…" }`,
  or `{ "userId": null }` to remove the referee. Returns `{ court, userId,
  useReferees, courtReferees }`.
- Who can score (`PATCH …/racket/matches/:n`): the owner/admin on any court.
  Anyone else only if they are the referee of that match's court and are not
  playing in it. If a court has no referee, only the owner/admin can score it.
  Other callers get a 403. The group `referee` role no longer gives scoring
  rights on court-sport events.
- UI: show the score dialog to the owner/admin, and to
  `currentUser == courtReferees[match.court]` when that user is not in
  either pair.

---

## 4. Test checklist

1. Badminton event, 20 players joined → move to Preparation.
2. Setup: Doubles, 3 courts, Round robin, Race to 21, 1 game → footer shows
   `10 pairs · 45 matches · about 3h 0m` (approximately).
3. Create pairs → 10 pairs, level bars shown. Swap two players → both cards update.
4. Confirm pairs → matches created; move to Ready, then Playing.
5. Enter `21-20` → error message. Enter `22-20` → saved.
6. Winner stays: after a result, a new match appears on the same court.
7. King of the court: after ALL courts report, round 2 appears with
   winners moved up.
8. A football event still shows the old team/match screens.
