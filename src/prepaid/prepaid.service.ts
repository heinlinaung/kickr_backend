// src/prepaid/prepaid.service.ts
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { Group, GroupDocument } from '../groups/schemas/group.schema';
import {
  GroupMember,
  GroupMemberDocument,
} from '../groups/schemas/group-member.schema';
import { Event, EventDocument } from '../events/schemas/event.schema';
import {
  EventPlayer,
  EventPlayerDocument,
} from '../events/schemas/event-player.schema';
import { usesCheckIn } from '../events/check-in';
import { User, UserDocument } from '../users/schemas/user.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { ImageKitService } from '../common/upload/imagekit.service';
import {
  clampLimit,
  decodeCursor,
  encodeCursor,
  keysetFilter,
} from '../common/pagination/cursor';
import { CURRENCY, pricePerPlayerCents } from '../finance/money';
import {
  PrepaidWallet,
  PrepaidWalletDocument,
} from './schemas/prepaid-wallet.schema';
import {
  TopupRequest,
  TopupRequestDocument,
} from './schemas/topup-request.schema';
import {
  PrepaidLedgerEntry,
  PrepaidLedgerEntryDocument,
} from './schemas/prepaid-ledger-entry.schema';
import {
  PrepaidIdempotencyKey,
  PrepaidIdempotencyKeyDocument,
} from './schemas/prepaid-idempotency-key.schema';
import {
  CreateManualEntryDto,
  CreateTopupRequestDto,
  DeductEventFeesDto,
  ListTopupRequestsQuery,
  PageQuery,
  RejectTopupRequestDto,
  UpdateMyWalletDto,
} from './dto/prepaid.dto';
import {
  DEFAULT_TOPUP_MAX_BAHT,
  DEFAULT_TOPUP_MIN_BAHT,
  LedgerType,
  REJECT_REASON_LABELS,
  SCREENSHOT_MAX_BYTES,
  SCREENSHOT_MIME_TYPES,
  TopupRejectReason,
} from './prepaid.constants';
import { formatCents, formatThb, parseAmountToSatang } from './prepaid-money';
import {
  eventCancelled,
  eventHasNoFee,
  eventNotInGroup,
  idempotencyInProgress,
  idempotencyKeyReused,
  insufficientBalance,
  invalidAmount,
  invalidApprover,
  invalidScreenshot,
  notApprover,
  notGroupMember,
  requestNotFound,
  requestNotPending,
  screenshotRequired,
  walletFrozen,
  walletNotFound,
} from './prepaid.errors';

type LeanGroup = {
  _id: Types.ObjectId;
  name: string;
  ownerId: Types.ObjectId;
  cashierId?: Types.ObjectId | null;
  paymentDetails?: {
    bankAccountNumber: string | null;
    bankName: string | null;
    accountHolderName: string | null;
    qrCodeUrl: string | null;
  } | null;
};

interface Access {
  group: LeanGroup;
  isOwner: boolean;
  isCashier: boolean;
  isApprover: boolean;
  isMember: boolean;
}

/** One ledger posting, in satang. */
interface Posting {
  groupId: Types.ObjectId;
  userId: Types.ObjectId;
  type: LedgerType;
  amount: number;
  createdBy: string;
  topupRequestId?: Types.ObjectId | null;
  eventId?: Types.ObjectId | null;
  method?: string | null;
  note?: string | null;
}

/** Per-member outcome of an event deduction. */
export interface DeductResult {
  userId: string;
  status: 'deducted' | 'skipped' | 'failed';
  code?: string;
  message?: string;
  amount?: string;
  balance?: string;
  balanceAfter?: string;
  required?: string;
  entryId?: string;
}

/** The fields of a top-up request the API shows. */
type RequestRow = Pick<
  TopupRequest,
  | 'groupId'
  | 'userId'
  | 'amount'
  | 'method'
  | 'screenshotUrl'
  | 'approverId'
  | 'status'
  | 'rejectReason'
  | 'rejectNote'
  | 'handledBy'
  | 'handledAt'
  | 'createdAt'
  | 'updatedAt'
> & { _id: Types.ObjectId };

/** The fields of a ledger row the API shows. */
type EntryRow = Pick<
  PrepaidLedgerEntry,
  | 'type'
  | 'amount'
  | 'balanceAfter'
  | 'topupRequestId'
  | 'eventId'
  | 'method'
  | 'note'
  | 'createdBy'
  | 'createdAt'
> & { _id: Types.ObjectId };

export type UserCard = {
  id: string;
  name: string | null;
  profileImage: string | null;
};

/**
 * Prepaid top-up (spec 2026-12-10).
 *
 * A member pays the owner or cashier outside KickR and files a top-up
 * request; an approver (group owner or cashier) approves it, which credits
 * the member's wallet in that group through an append-only ledger. Event
 * fees are taken from the wallet the same way. KickR only records: it never
 * holds or moves money.
 *
 * Every balance change is: conditional `$inc` on the wallet (the lock, and
 * what keeps the balance ≥ 0) + one ledger row carrying `balanceAfter`, in
 * one transaction.
 */
@Injectable()
export class PrepaidService {
  private readonly logger = new Logger(PrepaidService.name);

  /** Set once the server proves to be a standalone mongod (no transactions). */
  private transactionsUnsupported = false;

  constructor(
    @InjectConnection() private connection: Connection,
    @InjectModel(PrepaidWallet.name)
    private walletModel: Model<PrepaidWalletDocument>,
    @InjectModel(TopupRequest.name)
    private requestModel: Model<TopupRequestDocument>,
    @InjectModel(PrepaidLedgerEntry.name)
    private ledgerModel: Model<PrepaidLedgerEntryDocument>,
    @InjectModel(PrepaidIdempotencyKey.name)
    private idemModel: Model<PrepaidIdempotencyKeyDocument>,
    @InjectModel(Group.name) private groupModel: Model<GroupDocument>,
    @InjectModel(GroupMember.name)
    private memberModel: Model<GroupMemberDocument>,
    @InjectModel(Event.name) private eventModel: Model<EventDocument>,
    @InjectModel(EventPlayer.name)
    private playerModel: Model<EventPlayerDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private notificationsService: NotificationsService,
    private imagekit: ImageKitService,
    private config: ConfigService,
  ) {}

  // --- Plumbing --------------------------------------------------------------

  /**
   * Runs `fn` in a MongoDB transaction. On a standalone mongod (local dev)
   * it runs unsessioned with a warning — same fallback as FinanceService.
   * Production (Atlas) is a replica set, so this never triggers there.
   */
  async runInTransaction<T>(
    fn: (session: ClientSession | null) => Promise<T>,
  ): Promise<T> {
    if (this.transactionsUnsupported) return fn(null);
    const session = await this.connection.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await fn(session);
      });
      return result;
    } catch (err) {
      if (isTransactionUnsupported(err)) {
        this.transactionsUnsupported = true;
        this.logger.warn(
          'MongoDB does not support transactions here (standalone server); ' +
            'prepaid postings will run without atomicity',
        );
        return fn(null);
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Runs `fn` at most once per (caller, Idempotency-Key).
   *
   * The key row is inserted first and its unique index is the claim: a
   * repeat gets the stored response (`replayed: true`, so the caller skips
   * notifications), 409 while the first call still runs, or 422 if the key
   * was used for a different action. A call that fails releases its key so
   * the client can retry.
   */
  private async idempotent<T>(
    userId: string,
    key: string | undefined,
    scope: string,
    fn: () => Promise<T>,
  ): Promise<{ result: T; replayed: boolean }> {
    if (key === undefined || key === null) {
      return { result: await fn(), replayed: false };
    }
    const k = String(key).trim();
    if (!k || k.length > 255) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Idempotency-Key must be 1–255 characters',
      });
    }
    const owner = new Types.ObjectId(userId);
    try {
      await this.idemModel.create({ userId: owner, key: k, scope });
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
      const row = await this.idemModel
        .findOne({ userId: owner, key: k })
        .lean();
      if (!row) throw idempotencyInProgress();
      if (row.scope !== scope) throw idempotencyKeyReused();
      if (row.response == null) throw idempotencyInProgress();
      return { result: row.response as T, replayed: true };
    }
    try {
      const result = await fn();
      await this.idemModel.updateOne(
        { userId: owner, key: k },
        { $set: { response: JSON.parse(JSON.stringify(result)) } },
      );
      return { result, replayed: false };
    } catch (err) {
      await this.idemModel
        .deleteOne({ userId: owner, key: k })
        .catch(() => undefined);
      throw err;
    }
  }

  private async access(groupId: string, userId: string): Promise<Access> {
    if (!Types.ObjectId.isValid(groupId)) {
      throw new NotFoundException('Group not found');
    }
    const group = (await this.groupModel
      .findById(groupId)
      .select('name ownerId cashierId paymentDetails')
      .lean()) as LeanGroup | null;
    if (!group) throw new NotFoundException('Group not found');

    const isOwner = group.ownerId?.toString() === userId;
    const isCashier = group.cashierId?.toString() === userId;
    const isApprover = isOwner || isCashier;
    const isMember =
      isApprover || (await this.isApprovedMember(group._id, userId));
    return { group, isOwner, isCashier, isApprover, isMember };
  }

  private async isApprovedMember(
    groupId: Types.ObjectId,
    userId: string,
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(userId)) return false;
    const row = await this.memberModel
      .findOne({
        groupId,
        userId: new Types.ObjectId(userId),
        status: 'approved',
      })
      .select('_id')
      .lean();
    return !!row;
  }

  private async assertMember(groupId: string, userId: string) {
    const access = await this.access(groupId, userId);
    if (!access.isMember) throw notGroupMember();
    return access;
  }

  private async assertApprover(groupId: string, userId: string) {
    const access = await this.access(groupId, userId);
    if (!access.isMember) throw notGroupMember();
    if (!access.isApprover) throw notApprover();
    return access;
  }

  /** The group's approvers: the owner, then the cashier if different. */
  private approverIds(group: LeanGroup): string[] {
    const ids = [group.ownerId?.toString()];
    if (group.cashierId) ids.push(group.cashierId.toString());
    return [...new Set(ids.filter(Boolean))];
  }

  private topupLimits() {
    const min = Number(
      this.config.get('PREPAID_TOPUP_MIN_BAHT') ?? DEFAULT_TOPUP_MIN_BAHT,
    );
    const max = Number(
      this.config.get('PREPAID_TOPUP_MAX_BAHT') ?? DEFAULT_TOPUP_MAX_BAHT,
    );
    return {
      minSatang: (Number.isFinite(min) ? min : DEFAULT_TOPUP_MIN_BAHT) * 100,
      maxSatang: (Number.isFinite(max) ? max : DEFAULT_TOPUP_MAX_BAHT) * 100,
    };
  }

  private async userCards(ids: string[]): Promise<Map<string, UserCard>> {
    const unique = [...new Set(ids)].filter((id) => Types.ObjectId.isValid(id));
    if (!unique.length) return new Map();
    const users = await this.userModel
      .find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } })
      .select('name displayName profileImage')
      .lean<
        {
          _id: Types.ObjectId;
          name?: string;
          displayName?: string;
          profileImage?: string;
        }[]
      >();
    return new Map(
      users.map((u) => [
        u._id.toString(),
        {
          id: u._id.toString(),
          name: u.displayName || u.name || null,
          profileImage: u.profileImage ?? null,
        },
      ]),
    );
  }

  /**
   * Moves one wallet and appends its ledger row, inside `session`.
   *
   * A debit is conditional on `balance >= amount` (and, for event fees, on
   * `useForEvents`), so the balance can never go below 0 however many
   * calls race. A credit creates the wallet on first use unless
   * `requireExisting`. Returns null when the wallet did not match (none, too
   * little, or opted out) — the caller decides which error that is.
   */
  private async post(
    session: ClientSession | null,
    p: Posting,
    opts: { requireExisting?: boolean; requireUseForEvents?: boolean } = {},
  ) {
    const filter: Record<string, unknown> = {
      groupId: p.groupId,
      userId: p.userId,
    };
    if (p.amount < 0) filter.balance = { $gte: -p.amount };
    if (opts.requireUseForEvents) filter.useForEvents = true;
    const upsert = p.amount > 0 && !opts.requireExisting;

    const wallet = await this.walletModel.findOneAndUpdate(
      filter,
      { $inc: { balance: p.amount } },
      { returnDocument: 'after', upsert, setDefaultsOnInsert: true, session },
    );
    if (!wallet) return null;

    try {
      const [entry] = await this.ledgerModel.create(
        [
          {
            walletId: wallet._id,
            groupId: p.groupId,
            userId: p.userId,
            type: p.type,
            amount: p.amount,
            balanceAfter: wallet.balance,
            topupRequestId: p.topupRequestId ?? null,
            eventId: p.eventId ?? null,
            method: p.method ?? null,
            createdBy: new Types.ObjectId(p.createdBy),
            note: p.note ?? null,
          },
        ],
        { session },
      );
      return { wallet, entry };
    } catch (err) {
      // Inside a transaction the abort undoes the $inc. Without one (dev),
      // undo it by hand so the cached balance still equals the ledger.
      if (!session) {
        await this.walletModel
          .updateOne({ _id: wallet._id }, { $inc: { balance: -p.amount } })
          .catch(() => undefined);
      }
      throw err;
    }
  }

  // --- Formatting ------------------------------------------------------------

  private formatRequest(r: RequestRow, cards?: Map<string, UserCard>) {
    const userId = r.userId.toString();
    const reason = r.rejectReason as TopupRejectReason | null;
    return {
      id: r._id.toString(),
      groupId: r.groupId?.toString(),
      userId,
      ...(cards ? { member: cards.get(userId) ?? null } : {}),
      amount: formatCents(r.amount),
      currency: CURRENCY,
      method: r.method,
      screenshotUrl: r.screenshotUrl ?? null,
      approverId: r.approverId?.toString() ?? null,
      status: r.status,
      rejectReason: reason ?? null,
      rejectReasonLabel: reason ? REJECT_REASON_LABELS[reason] : null,
      rejectNote: r.rejectNote ?? null,
      handledBy: r.handledBy?.toString() ?? null,
      handledAt: r.handledAt ?? null,
      createdAt: r.createdAt ?? null,
      updatedAt: r.updatedAt ?? null,
    };
  }

  private formatEntry(e: EntryRow) {
    return {
      id: e._id.toString(),
      type: e.type,
      amount: formatCents(e.amount),
      balanceAfter: formatCents(e.balanceAfter),
      topupRequestId: e.topupRequestId?.toString() ?? null,
      eventId: e.eventId?.toString() ?? null,
      method: e.method ?? null,
      note: e.note ?? null,
      createdBy: e.createdBy?.toString() ?? null,
      createdAt: e.createdAt ?? null,
    };
  }

  private async ledgerPage(walletId: Types.ObjectId, query: PageQuery) {
    const limit = clampLimit(query.limit ?? NaN);
    const and: Record<string, unknown>[] = [{ walletId }];
    if (query.cursor) {
      and.push(keysetFilter(decodeCursor(query.cursor), 'createdAt', -1));
    }
    const rows = await this.ledgerModel
      .find({ $and: and })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean();
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const last = items[items.length - 1];
    return {
      items: items.map((e) => this.formatEntry(e)),
      hasMore,
      nextCursor:
        hasMore && last
          ? encodeCursor({
              d: new Date(last.createdAt!).toISOString(),
              i: last._id.toString(),
            })
          : null,
    };
  }

  /** Best-effort: a notification failure never fails the money operation. */
  private async notify(
    userIds: string[],
    groupId: string,
    title: string,
    body: string,
  ) {
    try {
      await this.notificationsService.notifyUsers(userIds, {
        title,
        body,
        type: 'group',
        refId: groupId,
      });
    } catch (err) {
      this.logger.warn(`Prepaid notification failed: ${err}`);
    }
  }

  // --- Member ----------------------------------------------------------------

  async getMyWallet(groupId: string, userId: string, query: PageQuery) {
    const { group } = await this.assertMember(groupId, userId);
    const uid = new Types.ObjectId(userId);
    const [wallet, pending] = await Promise.all([
      this.walletModel.findOne({ groupId: group._id, userId: uid }).lean(),
      this.requestModel
        .find({ groupId: group._id, userId: uid, status: 'pending' })
        .sort({ createdAt: -1 })
        .lean(),
    ]);
    const ledger = wallet
      ? await this.ledgerPage(wallet._id, query)
      : { items: [], hasMore: false, nextCursor: null };
    return {
      groupId: group._id.toString(),
      currency: CURRENCY,
      balance: formatCents(wallet?.balance ?? 0),
      useForEvents: wallet?.useForEvents ?? true,
      pendingRequests: pending.map((r) => this.formatRequest(r)),
      ledger,
    };
  }

  async updateMyWallet(
    groupId: string,
    userId: string,
    dto: UpdateMyWalletDto,
  ) {
    const { group } = await this.assertMember(groupId, userId);
    const wallet = await this.walletModel.findOneAndUpdate(
      { groupId: group._id, userId: new Types.ObjectId(userId) },
      { $set: { useForEvents: dto.useForEvents } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    return {
      groupId: group._id.toString(),
      currency: CURRENCY,
      balance: formatCents(wallet.balance ?? 0),
      useForEvents: wallet.useForEvents,
      updatedAt: wallet.updatedAt ?? null,
    };
  }

  /**
   * Who the member can send a top-up to. The group's payment QR and bank
   * details are managed by the cashier, so they ride on the cashier's entry.
   */
  async getApprovers(groupId: string, userId: string) {
    const { group } = await this.assertMember(groupId, userId);
    const ids = this.approverIds(group);
    const cards = await this.userCards(ids);
    const ownerId = group.ownerId?.toString();
    const cashierId = group.cashierId?.toString() ?? null;
    const details = group.paymentDetails ?? null;
    return {
      approvers: ids.map((id) => {
        const roles = [
          ...(id === ownerId ? ['owner'] : []),
          ...(id === cashierId ? ['cashier'] : []),
        ];
        const card = cards.get(id);
        return {
          userId: id,
          name: card?.name ?? null,
          profileImage: card?.profileImage ?? null,
          roles,
          promptPayQrUrl:
            id === cashierId ? (details?.qrCodeUrl ?? null) : null,
          bankDetails:
            id === cashierId && details
              ? {
                  bankName: details.bankName,
                  bankAccountNumber: details.bankAccountNumber,
                  accountHolderName: details.accountHolderName,
                }
              : null,
        };
      }),
      limits: (() => {
        const { minSatang, maxSatang } = this.topupLimits();
        return { min: formatCents(minSatang), max: formatCents(maxSatang) };
      })(),
    };
  }

  async createTopupRequest(
    groupId: string,
    userId: string,
    dto: CreateTopupRequestDto,
    file?: Express.Multer.File,
  ) {
    const { group } = await this.assertMember(groupId, userId);

    const amount = parseAmountToSatang(dto.amount, { wholeBaht: true });
    const { minSatang, maxSatang } = this.topupLimits();
    if (amount < minSatang || amount > maxSatang) {
      throw invalidAmount(
        `amount must be between ${formatThb(minSatang)} and ${formatThb(maxSatang)}`,
      );
    }

    const approvers = this.approverIds(group);
    if (!approvers.includes(dto.approverId)) throw invalidApprover();

    // Proof only for bank transfers; a stray screenshot on cash is ignored.
    let screenshotUrl: string | null = null;
    let screenshotFileId: string | null = null;
    if (dto.method === 'bank_transfer') {
      if (file) {
        if (!SCREENSHOT_MIME_TYPES.includes(file.mimetype)) {
          throw invalidScreenshot(
            'Screenshot must be a JPG, PNG or HEIC image',
          );
        }
        if (file.size > SCREENSHOT_MAX_BYTES) {
          throw invalidScreenshot('Screenshot must be 5 MB or smaller');
        }
        const uploaded = await this.imagekit.upload(
          file.buffer,
          `${groupId}-topup-${userId}-${Date.now()}`,
          'prepaid-topups',
        );
        screenshotFileId = uploaded.fileId;
        // HEIC does not render everywhere: serve it through ImageKit's
        // on-the-fly conversion to JPEG.
        screenshotUrl = /image\/hei[cf]/.test(file.mimetype)
          ? `${uploaded.url}${uploaded.url.includes('?') ? '&' : '?'}tr=f-jpg`
          : uploaded.url;
      } else if (dto.screenshotUrl) {
        screenshotUrl = dto.screenshotUrl;
      } else {
        throw screenshotRequired();
      }
    }

    const request = await this.requestModel.create({
      groupId: group._id,
      userId: new Types.ObjectId(userId),
      amount,
      method: dto.method,
      screenshotUrl,
      screenshotFileId,
      approverId: new Types.ObjectId(dto.approverId),
      status: 'pending',
    });

    const cards = await this.userCards([userId]);
    const name = cards.get(userId)?.name ?? 'A member';
    const methodLabel = dto.method === 'cash' ? 'cash' : 'bank transfer';
    const body = `${name} sent a ${formatThb(amount)} top-up (${methodLabel})`;
    // Push to the chosen approver; the others see it in-app only.
    await this.notify([dto.approverId], groupId, 'Top-up request', body);
    for (const other of approvers.filter(
      (id) => id !== dto.approverId && id !== userId,
    )) {
      try {
        await this.notificationsService.create({
          userId: other,
          title: 'Top-up request',
          body,
          type: 'group',
          refId: groupId,
        });
      } catch (err) {
        this.logger.warn(`Prepaid in-app notification failed: ${err}`);
      }
    }

    return this.formatRequest(request.toObject());
  }

  /** The requester, or any approver of the group. */
  async getTopupRequest(groupId: string, requestId: string, userId: string) {
    const access = await this.access(groupId, userId);
    const request = await this.loadRequest(access.group._id, requestId);
    const own = request.userId.toString() === userId;
    if (!own && !access.isApprover) throw requestNotFound();
    const cards = await this.userCards([request.userId.toString()]);
    return this.formatRequest(request, cards);
  }

  async cancelTopupRequest(groupId: string, requestId: string, userId: string) {
    const { group } = await this.access(groupId, userId);
    if (!Types.ObjectId.isValid(requestId)) throw requestNotFound();
    const updated = await this.requestModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(requestId),
          groupId: group._id,
          userId: new Types.ObjectId(userId),
          status: 'pending',
        },
        {
          $set: {
            status: 'cancelled',
            handledBy: new Types.ObjectId(userId),
            handledAt: new Date(),
          },
        },
        { returnDocument: 'after' },
      )
      .lean();
    if (updated) return this.formatRequest(updated);

    const existing = await this.loadRequest(group._id, requestId);
    if (existing.userId.toString() !== userId) throw requestNotFound();
    throw requestNotPending(existing.status);
  }

  private async loadRequest(groupId: Types.ObjectId, requestId: string) {
    if (!Types.ObjectId.isValid(requestId)) throw requestNotFound();
    const request = await this.requestModel
      .findOne({ _id: new Types.ObjectId(requestId), groupId })
      .lean();
    if (!request) throw requestNotFound();
    return request;
  }

  // --- Owner / cashier -------------------------------------------------------

  async listTopupRequests(
    groupId: string,
    userId: string,
    query: ListTopupRequestsQuery,
  ) {
    const { group } = await this.assertApprover(groupId, userId);
    const limit = clampLimit(query.limit ?? NaN);
    const and: Record<string, unknown>[] = [{ groupId: group._id }];
    if (query.status) and.push({ status: query.status });
    if (query.cursor) {
      and.push(keysetFilter(decodeCursor(query.cursor), 'createdAt', -1));
    }
    const rows = await this.requestModel
      .find({ $and: and })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean();
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const last = items[items.length - 1];

    const memberIds = items.map((r) => r.userId);
    const [cards, wallets] = await Promise.all([
      this.userCards(memberIds.map(String)),
      this.walletModel
        .find({ groupId: group._id, userId: { $in: memberIds } })
        .select('userId balance')
        .lean(),
    ]);
    const balances = new Map(
      wallets.map((w) => [w.userId.toString(), w.balance]),
    );

    return {
      items: items.map((r) => ({
        ...this.formatRequest(r, cards),
        currentBalance: formatCents(balances.get(r.userId.toString()) ?? 0),
      })),
      hasMore,
      nextCursor:
        hasMore && last
          ? encodeCursor({
              d: new Date(last.createdAt!).toISOString(),
              i: last._id.toString(),
            })
          : null,
    };
  }

  /**
   * Approve: in ONE transaction, flip the request pending → approved (the
   * conditional update is the row lock — a second approver gets
   * REQUEST_NOT_PENDING), then credit the wallet and append the top_up row.
   */
  async approveTopupRequest(
    groupId: string,
    requestId: string,
    userId: string,
    idempotencyKey?: string,
  ) {
    const { group } = await this.assertApprover(groupId, userId);
    if (!Types.ObjectId.isValid(requestId)) throw requestNotFound();
    const rid = new Types.ObjectId(requestId);

    const { result, replayed } = await this.idempotent(
      userId,
      idempotencyKey,
      `${groupId}:approve:${requestId}`,
      () =>
        this.runInTransaction(async (session) => {
          const request = await this.requestModel.findOneAndUpdate(
            { _id: rid, groupId: group._id, status: 'pending' },
            {
              $set: {
                status: 'approved',
                handledBy: new Types.ObjectId(userId),
                handledAt: new Date(),
              },
            },
            { returnDocument: 'after', session },
          );
          if (!request) {
            const existing = await this.requestModel
              .findOne({ _id: rid, groupId: group._id })
              .select('status')
              .session(session)
              .lean();
            if (!existing) throw requestNotFound();
            throw requestNotPending(existing.status);
          }
          const posted = await this.post(session, {
            groupId: group._id,
            userId: request.userId,
            type: 'top_up',
            amount: request.amount,
            topupRequestId: request._id,
            method: request.method,
            createdBy: userId,
          });
          return {
            request: this.formatRequest(request.toObject()),
            balanceAfter: formatCents(posted!.entry.balanceAfter),
            entry: this.formatEntry(posted!.entry),
          };
        }),
    );

    if (!replayed) {
      const amountSatang = parseAmountToSatang(result.request.amount);
      await this.notify(
        [result.request.userId],
        groupId,
        'Top-up approved',
        `${formatThb(amountSatang)} added to your prepaid in ${group.name}`,
      );
    }
    return result;
  }

  async rejectTopupRequest(
    groupId: string,
    requestId: string,
    userId: string,
    dto: RejectTopupRequestDto,
    idempotencyKey?: string,
  ) {
    const { group } = await this.assertApprover(groupId, userId);
    if (!Types.ObjectId.isValid(requestId)) throw requestNotFound();
    const rid = new Types.ObjectId(requestId);

    const { result, replayed } = await this.idempotent(
      userId,
      idempotencyKey,
      `${groupId}:reject:${requestId}`,
      async () => {
        const request = await this.requestModel
          .findOneAndUpdate(
            { _id: rid, groupId: group._id, status: 'pending' },
            {
              $set: {
                status: 'rejected',
                rejectReason: dto.reason,
                rejectNote: dto.note?.trim() || null,
                handledBy: new Types.ObjectId(userId),
                handledAt: new Date(),
              },
            },
            { returnDocument: 'after' },
          )
          .lean();
        if (!request) {
          const existing = await this.loadRequest(group._id, requestId);
          throw requestNotPending(existing.status);
        }
        return this.formatRequest(request);
      },
    );

    if (!replayed) {
      await this.notify(
        [result.userId],
        groupId,
        'Top-up rejected',
        `Top-up rejected: ${REJECT_REASON_LABELS[dto.reason as TopupRejectReason]}`,
      );
    }
    return result;
  }

  /**
   * Every member's balance, lowest first. Approved members without a
   * wallet show 0; wallets of people who left the group stay listed with
   * `frozen: true` until they are zeroed.
   */
  async listWallets(groupId: string, userId: string) {
    const { group } = await this.assertApprover(groupId, userId);
    const [wallets, members] = await Promise.all([
      this.walletModel.find({ groupId: group._id }).lean(),
      this.memberModel
        .find({ groupId: group._id, status: 'approved' })
        .select('userId')
        .lean(),
    ]);
    const memberIds = new Set(members.map((m) => m.userId.toString()));
    memberIds.add(group.ownerId.toString());

    const byUser = new Map(wallets.map((w) => [w.userId.toString(), w]));
    const userIds = new Set([...memberIds, ...byUser.keys()]);
    const cards = await this.userCards([...userIds]);

    const rows = [...userIds].map((id) => {
      const w = byUser.get(id);
      return {
        userId: id,
        member: cards.get(id) ?? null,
        balanceSatang: w?.balance ?? 0,
        useForEvents: w?.useForEvents ?? true,
        frozen: !memberIds.has(id),
        updatedAt: w?.updatedAt ?? null,
      };
    });
    rows.sort(
      (a, b) =>
        a.balanceSatang - b.balanceSatang ||
        (a.member?.name ?? '').localeCompare(b.member?.name ?? ''),
    );
    const total = rows.reduce((sum, r) => sum + r.balanceSatang, 0);
    return {
      currency: CURRENCY,
      total: formatCents(total),
      items: rows.map(({ balanceSatang, ...rest }) => ({
        ...rest,
        balance: formatCents(balanceSatang),
      })),
    };
  }

  /**
   * A manual ledger entry: money received directly (top_up), money given
   * back or a fee returned (refund), or a correction (adjust).
   *
   * For someone who left the group the wallet is frozen: only entries that
   * lower the balance are accepted, so the approver can zero it.
   */
  async createManualEntry(
    groupId: string,
    targetUserId: string,
    userId: string,
    dto: CreateManualEntryDto,
    idempotencyKey?: string,
  ) {
    const { group } = await this.assertApprover(groupId, userId);
    if (!Types.ObjectId.isValid(targetUserId)) throw walletNotFound();
    const target = new Types.ObjectId(targetUserId);

    const amount = parseAmountToSatang(dto.amount, { signed: true });
    if (dto.type === 'top_up' && amount < 0) {
      throw invalidAmount('A top_up entry must be positive');
    }

    let eventId: Types.ObjectId | null = null;
    if (dto.eventId) {
      const event = await this.eventModel
        .findOne({ _id: new Types.ObjectId(dto.eventId), groupId: group._id })
        .select('_id')
        .lean();
      if (!event) throw eventNotInGroup();
      eventId = event._id;
    }

    const isMember =
      group.ownerId.toString() === targetUserId ||
      (await this.isApprovedMember(group._id, targetUserId));
    if (!isMember) {
      const wallet = await this.walletModel
        .findOne({ groupId: group._id, userId: target })
        .select('_id')
        .lean();
      if (!wallet) throw walletNotFound();
      if (amount > 0) throw walletFrozen();
    }

    const { result, replayed } = await this.idempotent(
      userId,
      idempotencyKey,
      `${groupId}:entry:${targetUserId}`,
      () =>
        this.runInTransaction(async (session) => {
          const posted = await this.post(session, {
            groupId: group._id,
            userId: target,
            type: dto.type as LedgerType,
            amount,
            eventId,
            method: dto.type === 'top_up' ? (dto.method ?? null) : null,
            note: dto.note?.trim() || null,
            createdBy: userId,
          });
          if (!posted) {
            const wallet = await this.walletModel
              .findOne({ groupId: group._id, userId: target })
              .select('balance')
              .session(session)
              .lean();
            if (!wallet) throw walletNotFound();
            throw insufficientBalance(
              formatCents(wallet.balance),
              formatCents(-amount),
            );
          }
          return {
            userId: targetUserId,
            balanceAfter: formatCents(posted.entry.balanceAfter),
            entry: this.formatEntry(posted.entry),
          };
        }),
    );

    if (!replayed && dto.type === 'top_up') {
      await this.notify(
        [targetUserId],
        groupId,
        'Prepaid top-up',
        `${formatThb(amount)} added to your prepaid in ${group.name}`,
      );
    }
    return result;
  }

  /**
   * Takes an event's fee from each listed member's wallet. Each member is
   * its own transaction: one with too little balance gets
   * INSUFFICIENT_BALANCE in its result line and the others still go
   * through. A member is charged at most once per event (unique index on
   * the ledger), so calling this again only charges who was missed.
   */
  async deductEventFees(
    groupId: string,
    eventId: string,
    userId: string,
    dto: DeductEventFeesDto,
    idempotencyKey?: string,
  ) {
    const { group } = await this.assertApprover(groupId, userId);
    if (!Types.ObjectId.isValid(eventId)) throw eventNotInGroup();
    const event = await this.eventModel
      .findOne({ _id: new Types.ObjectId(eventId), groupId: group._id })
      .select(
        'title status type checkInEnabled price additionalPrice takeAdditionalPrice updatedPrice',
      )
      .lean();
    if (!event) throw eventNotInGroup();
    if (event.status === 'cancelled') throw eventCancelled();
    const fee = pricePerPlayerCents(event);
    if (fee <= 0) throw eventHasNoFee();
    const eid = event._id;

    const { result, replayed } = await this.idempotent(
      userId,
      idempotencyKey,
      `${groupId}:deduct:${eventId}`,
      async () => {
        const ids = [...new Set(dto.userIds)];
        const oids = ids.map((id) => new Types.ObjectId(id));
        const [members, wallets] = await Promise.all([
          this.memberModel
            .find({
              groupId: group._id,
              userId: { $in: oids },
              status: 'approved',
            })
            .select('userId')
            .lean(),
          this.walletModel
            .find({ groupId: group._id, userId: { $in: oids } })
            .lean(),
        ]);
        const memberSet = new Set(members.map((m) => m.userId.toString()));
        memberSet.add(group.ownerId.toString());
        // Check-in events charge only players who turned up.
        const checkedIn = usesCheckIn(event)
          ? new Set(
              (
                await this.playerModel
                  .find({
                    eventId: eid,
                    userId: { $in: oids },
                    status: 'joined',
                    checkInTime: { $ne: null },
                  })
                  .select('userId')
                  .lean()
              ).map((p) => String(p.userId)),
            )
          : null;
        const walletByUser = new Map(
          wallets.map((w) => [w.userId.toString(), w]),
        );

        const results: DeductResult[] = [];
        for (const id of ids) {
          if (checkedIn && !checkedIn.has(id)) {
            results.push({
              userId: id,
              status: 'skipped',
              code: 'NOT_CHECKED_IN',
              message: 'Did not check in to this event, so not charged',
            });
            continue;
          }
          results.push(
            await this.deductOne(group._id, eid, fee, id, userId, {
              isMember: memberSet.has(id),
              wallet: walletByUser.get(id) ?? null,
            }),
          );
        }
        const count = (s: DeductResult['status']) =>
          results.filter((r) => r.status === s).length;
        return {
          eventId,
          fee: formatCents(fee),
          currency: CURRENCY,
          deducted: count('deducted'),
          skipped: count('skipped'),
          failed: count('failed'),
          results,
        };
      },
    );

    if (!replayed) {
      for (const r of result.results) {
        if (r.status === 'deducted') {
          const left = parseAmountToSatang(r.balanceAfter!, { signed: true });
          await this.notify(
            [r.userId],
            groupId,
            'Prepaid used',
            `${formatThb(fee)} used for ${event.title} · ${formatThb(left)} left`,
          );
          if (left < fee) await this.notifyLow(r.userId, groupId);
        } else if (r.code === 'INSUFFICIENT_BALANCE') {
          await this.notifyLow(r.userId, groupId);
        }
      }
    }
    return result;
  }

  private notifyLow(userId: string, groupId: string) {
    return this.notify(
      [userId],
      groupId,
      'Low prepaid',
      'Low prepaid — top up to cover your next event',
    );
  }

  private async deductOne(
    groupOid: Types.ObjectId,
    eventOid: Types.ObjectId,
    fee: number,
    memberId: string,
    actorId: string,
    ctx: {
      isMember: boolean;
      wallet: { _id: Types.ObjectId; useForEvents?: boolean } | null;
    },
  ): Promise<DeductResult> {
    const required = formatCents(fee);
    if (!ctx.isMember) {
      return {
        userId: memberId,
        status: 'skipped',
        code: 'NOT_GROUP_MEMBER',
        message: 'Not a member of this group',
      };
    }
    if (!ctx.wallet) {
      return {
        userId: memberId,
        status: 'failed',
        code: 'INSUFFICIENT_BALANCE',
        message: 'Not enough prepaid balance',
        balance: formatCents(0),
        required,
      };
    }
    if (ctx.wallet.useForEvents === false) {
      return {
        userId: memberId,
        status: 'skipped',
        code: 'USE_FOR_EVENTS_OFF',
        message: 'Member turned off prepaid for events',
      };
    }
    const already = await this.ledgerModel.exists({
      walletId: ctx.wallet._id,
      eventId: eventOid,
      type: 'event_fee',
    });
    if (already) {
      return {
        userId: memberId,
        status: 'skipped',
        code: 'ALREADY_DEDUCTED',
        message: 'The fee for this event was already taken',
      };
    }

    try {
      const posted = await this.runInTransaction((session) =>
        this.post(
          session,
          {
            groupId: groupOid,
            userId: new Types.ObjectId(memberId),
            type: 'event_fee',
            amount: -fee,
            eventId: eventOid,
            createdBy: actorId,
          },
          { requireExisting: true, requireUseForEvents: true },
        ),
      );
      if (!posted) {
        const now = await this.walletModel
          .findById(ctx.wallet._id)
          .select('balance useForEvents')
          .lean();
        if (now && now.useForEvents === false) {
          return {
            userId: memberId,
            status: 'skipped',
            code: 'USE_FOR_EVENTS_OFF',
            message: 'Member turned off prepaid for events',
          };
        }
        return {
          userId: memberId,
          status: 'failed',
          code: 'INSUFFICIENT_BALANCE',
          message: 'Not enough prepaid balance',
          balance: formatCents(now?.balance ?? 0),
          required,
        };
      }
      return {
        userId: memberId,
        status: 'deducted',
        amount: formatCents(-fee),
        balanceAfter: formatCents(posted.entry.balanceAfter),
        entryId: posted.entry._id.toString(),
      };
    } catch (err) {
      if (isDuplicateKey(err)) {
        return {
          userId: memberId,
          status: 'skipped',
          code: 'ALREADY_DEDUCTED',
          message: 'The fee for this event was already taken',
        };
      }
      this.logger.error(`Prepaid deduction failed for ${memberId}: ${err}`);
      return {
        userId: memberId,
        status: 'failed',
        code: 'DEDUCTION_FAILED',
        message: 'Could not deduct — try again',
      };
    }
  }
}

function isTransactionUnsupported(err: unknown): boolean {
  const e = err as { code?: number; message?: string } | null;
  return (
    e?.code === 20 ||
    /Transaction numbers are only allowed on a replica set|does not support retryable writes/i.test(
      e?.message ?? '',
    )
  );
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: number } | null)?.code === 11000;
}
