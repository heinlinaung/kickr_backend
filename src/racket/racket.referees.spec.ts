import {
  invalidCourtReferees,
  refereeForCourt,
  refereeScoringDenial,
} from './racket.referees';

const REF = 'ref-1';
const OTHER = 'user-2';
const setup = (over: Record<string, unknown> = {}) => ({
  useReferees: true,
  courtReferees: [{ court: 1, userId: REF }],
  ...over,
});

describe('refereeForCourt', () => {
  it('finds the referee of a court', () => {
    expect(refereeForCourt(setup(), 1)).toBe(REF);
  });

  it('is null for a court without one', () => {
    expect(refereeForCourt(setup(), 2)).toBeNull();
  });

  it('is null when referees are switched off', () => {
    expect(refereeForCourt(setup({ useReferees: false }), 1)).toBeNull();
  });
});

describe('refereeScoringDenial', () => {
  it('lets the assigned referee score their court', () => {
    expect(refereeScoringDenial(setup(), 1, REF, [OTHER])).toBeNull();
  });

  it('refuses the referee on another court', () => {
    expect(refereeScoringDenial(setup(), 2, REF, [])).toMatch(/owner\/admin/);
  });

  it('refuses a referee who is playing in the match', () => {
    expect(refereeScoringDenial(setup(), 1, REF, [REF])).toMatch(/playing/);
  });

  it('refuses everyone else on a court with no referee', () => {
    expect(refereeScoringDenial(setup(), 3, OTHER, [])).not.toBeNull();
  });

  it('refuses even the assigned referee when referees are off', () => {
    expect(
      refereeScoringDenial(setup({ useReferees: false }), 1, REF, []),
    ).not.toBeNull();
  });
});

describe('invalidCourtReferees', () => {
  const eligible = new Set([REF, OTHER]);

  it('accepts one eligible referee per existing court', () => {
    expect(
      invalidCourtReferees(
        [
          { court: 1, userId: REF },
          { court: 2, userId: OTHER },
        ],
        2,
        eligible,
      ),
    ).toBeNull();
  });

  it('rejects a court beyond courtCount', () => {
    expect(
      invalidCourtReferees([{ court: 3, userId: REF }], 2, eligible),
    ).toMatch(/does not exist/);
  });

  it('rejects two referees on one court', () => {
    expect(
      invalidCourtReferees(
        [
          { court: 1, userId: REF },
          { court: 1, userId: OTHER },
        ],
        2,
        eligible,
      ),
    ).toMatch(/more than one/);
  });

  it('rejects someone who has not joined', () => {
    expect(
      invalidCourtReferees([{ court: 1, userId: 'stranger' }], 2, eligible),
    ).toMatch(/joined/);
  });
});
