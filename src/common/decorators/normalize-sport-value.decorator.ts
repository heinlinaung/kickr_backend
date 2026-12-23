// src/common/decorators/normalize-sport-value.decorator.ts
import { Transform } from 'class-transformer';

/**
 * Trims and lowercases a sport value (`sportType`) before validation.
 *
 * `sporttypes.value` is stored trimmed and lowercased, and
 * SportTypesService.assertValid compares exactly — so a client sending
 * 'Padel' or 'padel ' was refused with "Unknown sportType" even though the
 * sport exists. Normalizing here also keeps what groups/events store in the
 * same form as the collection. Non-strings pass through for @IsString to reject.
 */
export const NormalizeSportValue = () =>
  Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );
