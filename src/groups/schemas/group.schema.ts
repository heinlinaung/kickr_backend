// src/groups/schemas/group.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type GroupDocument = HydratedDocument<Group>;

@Schema({ timestamps: true })
export class Group {
  @Prop({ required: true })
  name: string;

  @Prop()
  description: string;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  ownerId: Types.ObjectId;

  @Prop()
  wallpaper: string;

  @Prop()
  wallpaperFileId: string;

  @Prop()
  logo: string;

  @Prop()
  logoFileId: string;

  /**
   * The sport this group plays, and the source of truth for every event under
   * the group: an event with a `groupId` always carries its group's sportType
   * (EventsService copies it on create and propagates changes).
   *
   * A plain value from the `sporttypes` collection — deliberately NOT an
   * ObjectId ref. No schema-level enum: the allowed values live in that
   * collection now (seeded by `scripts/seed-sport-types.ts`), and create/update
   * validate against it in the service, so adding a sport is a seed re-run
   * rather than a deploy.
   */
  @Prop()
  sportType: string;

  @Prop({ trim: true })
  handle: string;

  // Where the team is based. Deliberately on the Group rather than derived from
  // Group.locations -> Location: a team's country/city is a property of the team,
  // not of any one pitch it plays on, and GET /events?region= filters on it.
  //
  // Stored LOWERCASE. `?region=` matches these values, and mixed casing made
  // that filter silently miss: a group saved as "Yangon" was invisible to
  // `?region=yangon`. Normalising on write means one canonical form in the
  // database rather than a case-insensitive comparison at every read site.
  // Free text for now — no country/city reference list exists yet.
  @Prop({ trim: true, lowercase: true })
  country: string;

  @Prop({ trim: true, lowercase: true })
  city: string;

  /**
   * Free-form rules text.
   *
   * Was `string[]` (one entry per rule); now a single block of text, so the
   * client owns presentation entirely instead of the API imposing a bullet
   * structure. `scripts/migrate-group-rules-to-text.ts` joins existing arrays
   * with newlines.
   *
   * Deliberately NO `trim: true`: newlines are meaningful here, and trimming
   * would strip leading/trailing ones. The client must render with
   * `white-space: pre-line` (or split on `\n`) or the text collapses into one
   * paragraph — the most likely way this looks broken while the API is correct.
   */
  @Prop({ type: String, default: '' })
  rules: string;

  /**
   * The team's kits — one { top, pant } colour pair per jersey set, since a
   * team usually has two or three (home / away / third). Free-text colours;
   * either may be omitted.
   */
  @Prop({
    type: [
      {
        top: { type: String, trim: true },
        pant: { type: String, trim: true },
        _id: false,
      },
    ],
    default: [],
  })
  jerseyColors: { top?: string; pant?: string }[];

  @Prop({ type: [{ type: Types.ObjectId, ref: 'Location' }], default: [] })
  locations: Types.ObjectId[];

  @Prop({ default: false })
  isPrivate: boolean;

  @Prop({ default: 22 })
  maxPlayers: number;

  /**
   * Whether approved members may read an event's individual expense entries
   * (`GET /events/:id/expenses`). Off by default: members get per-category
   * totals from the finance summary, and the line items stay with the
   * cashier and owner.
   */
  @Prop({ default: false })
  showExpenseDetailsToMembers: boolean;

  @Prop()
  inviteCode: string;

  @Prop()
  inviteCodeExpiry: Date;

  /**
   * The group's cashier — the ONE member who reviews payment submissions and
   * manages the receiving bank details. Appointed by the owner
   * (`PATCH /groups/:id/cashier`), who may appoint themself; null means no
   * cashier yet, and payment reviews are BLOCKED until one is set.
   *
   * Deliberately on the group rather than a member-role value: "one cashier
   * per group" is an invariant a single field enforces for free, where a role
   * would need a uniqueness rule across the members collection.
   */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  cashierId: Types.ObjectId | null;

  /**
   * Where members send bank transfers: account details plus a payment QR
   * image. Managed by the cashier, readable by any approved member (they
   * need it to pay). Null until the cashier first sets it.
   */
  @Prop({
    type: {
      bankAccountNumber: { type: String, default: null },
      bankName: { type: String, default: null },
      accountHolderName: { type: String, default: null },
      qrCodeUrl: { type: String, default: null },
      qrCodeFileId: { type: String, default: null },
      _id: false,
    },
    default: null,
  })
  paymentDetails: {
    bankAccountNumber: string | null;
    bankName: string | null;
    accountHolderName: string | null;
    qrCodeUrl: string | null;
    qrCodeFileId: string | null;
  } | null;

  /**
   * Whether the group may run tournaments. A group owner or admin asks for it
   * (`POST /groups/:groupId/tournament-permission`); only a superadmin turns
   * it on (approving the request) or off (revoking). While on, every approved
   * owner/admin of the group can create and manage the group's tournaments;
   * while off, nobody can, and its existing tournaments are read-only.
   *
   * No group DTO accepts it, so no client can set it on itself.
   */
  @Prop({ default: false })
  tournamentEnabled: boolean;

  /** When `tournamentEnabled` last changed, and which superadmin changed it. */
  @Prop({ type: Date, default: null })
  tournamentEnabledAt: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  tournamentEnabledBy: Types.ObjectId | null;
}

export const GroupSchema = SchemaFactory.createForClass(Group);
GroupSchema.index({ inviteCode: 1 }, { unique: true, sparse: true });
GroupSchema.index({ handle: 1 }, { unique: true, sparse: true });
GroupSchema.index({ name: 'text' });
// Supports GET /events?region= resolving groups by country or city.
GroupSchema.index({ country: 1, city: 1 });
