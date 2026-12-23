import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateGroupDto } from './create-group.dto';
import { UpdateGroupDto } from './update-group.dto';
import { UpdateMemberRoleDto } from './update-member-role.dto';

// Mirrors the global pipe configured in src/main.ts
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

const run = (metatype: any, body: any) =>
  pipe.transform(body, { type: 'body', metatype });

/** Resolves to the flattened validation messages for a rejected payload. */
async function expectRejected(metatype: any, body: any): Promise<string> {
  try {
    await run(metatype, body);
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return JSON.stringify((e as BadRequestException).getResponse());
  }
  throw new Error(
    `expected ${metatype.name} to reject ${JSON.stringify(body)} but it was accepted`,
  );
}

describe('CreateGroupDto', () => {
  it('rejects the removed flat location fields instead of silently dropping them', async () => {
    for (const field of ['locationName', 'latitude', 'longitude']) {
      const msg = await expectRejected(CreateGroupDto, {
        name: 'Bangkok FC',
        [field]: field === 'locationName' ? 'Lumpini Park' : 13.7563,
      });
      expect(msg).toContain(`property ${field} should not exist`);
    }
  });

  it('accepts locationIds (max 5 mongo ids) in place of the flat trio', async () => {
    const ids = ['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012'];
    const out: any = await run(CreateGroupDto, {
      name: 'Bangkok FC',
      locationIds: ids,
    });
    expect(out.locationIds).toEqual(ids);

    expect(
      await expectRejected(CreateGroupDto, {
        name: 'Bangkok FC',
        locationIds: ['not-an-id'],
      }),
    ).toContain('locationIds');

    expect(
      await expectRejected(CreateGroupDto, {
        name: 'Bangkok FC',
        locationIds: new Array(6).fill('507f1f77bcf86cd799439011'),
      }),
    ).toContain('locationIds');
  });

  it('rejects a handle with spaces/uppercase, accepts a slug handle', async () => {
    expect(
      await expectRejected(CreateGroupDto, {
        name: 'Bangkok FC',
        handle: 'Bangkok FC',
      }),
    ).toContain(
      'handle must be lowercase alphanumeric, dot, dash or underscore',
    );

    const out: any = await run(CreateGroupDto, {
      name: 'Bangkok FC',
      handle: 'bangkok-fc',
    });
    expect(out.handle).toBe('bangkok-fc');
  });

  it('lowercases country and city on create too', async () => {
    const out: any = await run(CreateGroupDto, {
      name: 'Bangkok FC',
      country: 'Thailand',
      city: 'BANGKOK',
    });
    expect(out.country).toBe('thailand');
    expect(out.city).toBe('bangkok');
  });

  // The DTO no longer carries a hardcoded enum — allowed values live in the
  // `sporttypes` collection and GroupsService checks against it, so an unknown
  // sport is rejected in the SERVICE (see groups.service.spec), not here. The
  // DTO's job is only the shape.
  it('passes sportType through as a string; a non-string is rejected', async () => {
    const out: any = await run(CreateGroupDto, {
      name: 'Bangkok FC',
      sportType: 'football',
    });
    expect(out.sportType).toBe('football');

    expect(
      await expectRejected(CreateGroupDto, {
        name: 'Bangkok FC',
        sportType: 42,
      }),
    ).toContain('sportType');
  });

  // sporttypes.value is stored trimmed and lowercased and assertValid compares
  // exactly, so 'Padel ' must reach the service as 'padel'.
  it('trims and lowercases sportType', async () => {
    const created: any = await run(CreateGroupDto, {
      name: 'Bangkok Padel',
      sportType: '  Padel ',
    });
    expect(created.sportType).toBe('padel');

    const updated: any = await run(UpdateGroupDto, { sportType: 'PADEL' });
    expect(updated.sportType).toBe('padel');
  });
});

describe('UpdateGroupDto', () => {
  it('accepts rules as a multi-line text block', async () => {
    const text = 'a\nb\nc\nd\ne\nf';
    const out: any = await run(UpdateGroupDto, { rules: text });
    expect(out.rules).toBe(text);
  });

  it('lowercases country and city', async () => {
    // Stored lowercase so `GET /events?region=` can match a canonical form.
    const out: any = await run(UpdateGroupDto, {
      country: 'Myanmar',
      city: 'Yangon',
    });
    expect(out.country).toBe('myanmar');
    expect(out.city).toBe('yangon');
  });

  it('trims surrounding whitespace on country and city', async () => {
    const out: any = await run(UpdateGroupDto, {
      country: '  THAILAND  ',
      city: '  Bangkok ',
    });
    expect(out.country).toBe('thailand');
    expect(out.city).toBe('bangkok');
  });

  it('rejects a non-string rules value', async () => {
    // Was string[]; an array is now the wrong type entirely.
    expect(await expectRejected(UpdateGroupDto, { rules: ['a'] })).toContain(
      'rules',
    );
  });

  it('accepts sportType/handle/isPrivate', async () => {
    const out: any = await run(UpdateGroupDto, {
      sportType: 'padel',
      handle: 'bkk.fc_2',
      isPrivate: true,
    });
    expect(out).toMatchObject({
      sportType: 'padel',
      handle: 'bkk.fc_2',
      isPrivate: true,
    });
  });
});

describe('UpdateMemberRoleDto', () => {
  it("rejects role 'owner' — ownership is not transferable via this DTO", async () => {
    expect(
      await expectRejected(UpdateMemberRoleDto, { role: 'owner' }),
    ).toContain('role');
  });

  it('accepts every assignable role and coerces level from a string', async () => {
    for (const role of [
      'admin',
      'captain',
      'vice-captain',
      'referee',
      'member',
    ]) {
      const out: any = await run(UpdateMemberRoleDto, { role });
      expect(out.role).toBe(role);
    }
    const out: any = await run(UpdateMemberRoleDto, { level: '3' });
    expect(out.level).toBe(3);
  });

  it('rejects an unknown role', async () => {
    // Guards against a typo like 'vicecaptain' silently becoming a real role.
    expect(
      await expectRejected(UpdateMemberRoleDto, { role: 'vicecaptain' }),
    ).toContain('role');
  });

  it('rejects an out-of-range level', async () => {
    expect(await expectRejected(UpdateMemberRoleDto, { level: 4 })).toContain(
      'level',
    );
  });
});

describe('CreateGroupDto — rules', () => {
  it('accepts a long text block (no line cap)', async () => {
    const text = Array.from({ length: 20 }, (_, i) => `rule ${i}`).join('\n');
    const out: any = await run(CreateGroupDto, { name: 'FC', rules: text });
    expect(out.rules).toBe(text);
  });

  it('preserves newlines and non-ASCII text verbatim', async () => {
    // The caveat most likely to regress: no trim, no transform, so interior
    // blank lines and Burmese script must survive byte-for-byte.
    const text =
      '\u1015\u103d\u1032\u1019\u1010\u102d\u102f\u1004\u103a\u1001\u1004\u103a ( 15-30 ) \u1019\u102d\u1014\u1005\u103a\n\u1005\u1031\u102c\u1015\u103c\u102e\u1038\n\na\n\nb';
    const out: any = await run(CreateGroupDto, { name: 'FC', rules: text });
    expect(out.rules).toBe(text);
  });

  it('rejects a non-string rules value', async () => {
    expect(
      await expectRejected(CreateGroupDto, {
        name: 'FC',
        rules: ['ok'],
      }),
    ).toContain('rules');
  });

  it('is optional', async () => {
    const out: any = await run(CreateGroupDto, { name: 'FC' });
    expect(out.rules).toBeUndefined();
  });
});

describe('CreateGroupDto — jerseyColors', () => {
  it('accepts several { top, pant } kits and trims the colours', async () => {
    const out: any = await run(CreateGroupDto, {
      name: 'FC',
      jerseyColors: [
        { top: ' white ', pant: 'white' },
        { top: 'red', pant: '#000000' },
      ],
    });
    expect(out.jerseyColors).toEqual([
      { top: 'white', pant: 'white' },
      { top: 'red', pant: '#000000' },
    ]);
  });

  it('is optional', async () => {
    const out: any = await run(CreateGroupDto, { name: 'FC' });
    expect(out.jerseyColors).toBeUndefined();
  });

  it('allows a kit with only top or only pant', async () => {
    const out: any = await run(CreateGroupDto, {
      name: 'FC',
      jerseyColors: [{ top: 'white' }, { pant: 'black' }],
    });
    expect(out.jerseyColors).toEqual([{ top: 'white' }, { pant: 'black' }]);
  });

  it('rejects an unknown key or more than 5 kits', async () => {
    expect(
      await expectRejected(CreateGroupDto, {
        name: 'FC',
        jerseyColors: [{ top: 'white', pant: 'white', socks: 'white' }],
      }),
    ).toContain('socks');
    expect(
      await expectRejected(CreateGroupDto, {
        name: 'FC',
        jerseyColors: Array(6).fill({ top: 'white', pant: 'white' }),
      }),
    ).toContain('jerseyColors');
  });
});

describe('UpdateGroupDto — jerseyColors', () => {
  it('accepts a replacement kit list', async () => {
    const out: any = await run(UpdateGroupDto, {
      jerseyColors: [{ top: 'blue', pant: 'white' }],
    });
    expect(out.jerseyColors).toEqual([{ top: 'blue', pant: 'white' }]);
  });
});
