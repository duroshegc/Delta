import crypto from "node:crypto";
import { ObjectId, type Collection, type Db } from "mongodb";
import { env } from "../config/env";
import { COLLECTIONS } from "../types/database";
import { ValidationError } from "../utils/errors";

/**
 * "Hide me from people I know". The phone scrambles the numbers and addresses
 * (SHA-256) before it sends them, and they are scrambled again here with our
 * own key, so that a stolen copy cannot be tried against every phone number.
 * Names and readable numbers never reach us. It works both ways, even when
 * only one of two people saved the other, and nobody is told about it.
 */

/** The most contacts looked at per member. */
export const MOST_CONTACTS = 10_000;
/** The most numbers and addresses someone can type in themselves. */
export const MOST_BY_HAND = 200;
const BATCH = 2_000;

interface KnownPeople {
  _id: ObjectId;
  userId: ObjectId;
  contacts: string[];
  byHand: string[];
  /** Members found with any of these */
  members: ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

/** How others may have saved a member. */
interface MemberContact {
  _id: ObjectId;
  userId: ObjectId;
  kind: "email" | "phone";
  hash: string;
}

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const scramble = (hash: string) =>
  crypto.createHmac("sha256", env.CONTACT_HASH_SECRET).update(hash).digest("base64url").slice(0, 24);
const scrambleAll = (hashes: string[]) => [...new Set(hashes.map(scramble))];

/** What the app sends for an address. Phone numbers are "tel:+15551234567". */
export const emailHash = (email: string) => sha256(`mailto:${email.trim().toLowerCase()}`);

export class KnownPeopleService {
  private lists: Collection<KnownPeople>;
  private ways: Collection<MemberContact>;

  constructor(private db: Db) {
    this.lists = db.collection<KnownPeople>(COLLECTIONS.KNOWN_PEOPLE);
    this.ways = db.collection<MemberContact>(COLLECTIONS.MEMBER_CONTACTS);
  }

  /** What the settings show. Never how many of them are on Delta. */
  async status(userId: ObjectId) {
    const [list, phone] = await Promise.all([
      this.lists.findOne({ userId }),
      this.ways.findOne({ userId, kind: "phone" }),
    ]);
    return {
      on: Boolean(list),
      contacts: list?.contacts.length ?? 0,
      addedByHand: list?.byHand.length ?? 0,
      hasPhone: Boolean(phone),
    };
  }

  /** Turns it on, with everyone in the member's contacts at this moment. */
  async setContacts(userId: ObjectId, hashes: string[]): Promise<void> {
    const now = new Date();
    await this.lists.updateOne({ userId }, {
      $set: { contacts: scrambleAll(hashes.slice(0, MOST_CONTACTS)), updatedAt: now },
      $setOnInsert: { byHand: [], members: [], createdAt: now },
    }, { upsert: true });
    await this.refresh(userId);
  }

  /** Someone who is not in the member's contacts. */
  async addByHand(userId: ObjectId, hashes: string[]): Promise<void> {
    const list = await this.lists.findOne({ userId });
    if (!list) throw new ValidationError("Turn this on first");
    const byHand = [...new Set([...list.byHand, ...scrambleAll(hashes)])];
    if (byHand.length > MOST_BY_HAND) throw new ValidationError(`You can add up to ${MOST_BY_HAND} people yourself`);
    await this.lists.updateOne({ userId }, { $set: { byHand, updatedAt: new Date() } });
    await this.refresh(userId);
  }

  async clearByHand(userId: ObjectId): Promise<void> {
    await this.lists.updateOne({ userId }, { $set: { byHand: [], updatedAt: new Date() } });
    await this.refresh(userId);
  }

  /** Their own number, so that people who saved it do not see them. Nobody else ever does. */
  async setPhone(userId: ObjectId, hash: string | null): Promise<void> {
    if (!hash) return this.forget(userId, "phone");
    if (!(await this.lists.findOne({ userId }))) throw new ValidationError("Turn this on first");
    await this.remember(userId, "phone", hash);
  }

  /** At sign-up, and whenever the address changes. */
  async setEmail(userId: ObjectId, email: string): Promise<void> {
    await this.remember(userId, "email", emailHash(email));
  }

  /** Deletes the contacts, those added by hand and the member's own number. */
  async turnOff(userId: ObjectId): Promise<void> {
    await this.lists.deleteOne({ userId });
    await this.forget(userId, "phone");
  }

  /** When an account is closed. */
  async erase(userId: ObjectId): Promise<void> {
    await Promise.all([this.lists.deleteOne({ userId }), this.ways.deleteMany({ userId })]);
    await this.lists.updateMany({ members: userId }, { $pull: { members: userId } });
  }

  /** Everyone this member knows, or who knows them. */
  async of(userId: ObjectId): Promise<ObjectId[]> {
    const lists = await this.lists.find({ $or: [{ userId }, { members: userId }] })
      .project<Pick<KnownPeople, "userId" | "members">>({ userId: 1, members: 1 }).toArray();
    return lists.flatMap((list) => list.userId.equals(userId) ? list.members : [list.userId]);
  }

  async areKnown(userA: ObjectId, userB: ObjectId): Promise<boolean> {
    return Boolean(await this.lists.findOne({ $or: [
      { userId: userA, members: userB }, { userId: userB, members: userA },
    ] }, { projection: { _id: 1 } }));
  }

  /** People who matched already keep seeing each other. */
  async isHidden(viewer: ObjectId, other: ObjectId): Promise<boolean> {
    return (await this.areKnown(viewer, other)) && !(await this.db.collection(COLLECTIONS.MATCHES)
      .findOne({ participants: { $all: [viewer, other] }, status: "active" }, { projection: { _id: 1 } }));
  }

  /** Members from before this existed. Safe to run at every start. */
  async addMissingEmails(): Promise<number> {
    const done = new Set((await this.ways.find({ kind: "email" }).project<Pick<MemberContact, "userId">>({ userId: 1 }).toArray())
      .map(({ userId }) => String(userId)));
    const members = (await this.db.collection(COLLECTIONS.USERS).find({ status: { $ne: "deleted" } })
      .project<{ _id: ObjectId; email: string }>({ email: 1 }).toArray()).filter(({ _id }) => !done.has(String(_id)));
    for (const { _id, email } of members) await this.setEmail(_id, email);
    return members.length;
  }

  private async remember(userId: ObjectId, kind: MemberContact["kind"], hash: string): Promise<void> {
    const scrambled = scramble(hash);
    await this.ways.updateOne({ userId, kind }, { $set: { hash: scrambled } }, { upsert: true });
    await this.recheck(userId);
    await this.lists.updateMany(
      { userId: { $ne: userId }, $or: [{ contacts: scrambled }, { byHand: scrambled }] }, { $addToSet: { members: userId } });
  }

  private async forget(userId: ObjectId, kind: MemberContact["kind"]): Promise<void> {
    await this.ways.deleteOne({ userId, kind });
    await this.recheck(userId);
  }

  /** Takes a member off the lists that no longer have a way to reach them. */
  private async recheck(userId: ObjectId): Promise<void> {
    const hashes = (await this.ways.find({ userId }).toArray()).map(({ hash }) => hash);
    await this.lists.updateMany(
      { members: userId, contacts: { $nin: hashes }, byHand: { $nin: hashes } }, { $pull: { members: userId } });
  }

  /** Finds who of the members is on this list. */
  private async refresh(userId: ObjectId): Promise<void> {
    const list = await this.lists.findOne({ userId });
    if (!list) return;
    const hashes = [...list.contacts, ...list.byHand];
    const members = new Map<string, ObjectId>();
    for (let i = 0; i < hashes.length; i += BATCH) {
      for (const way of await this.ways.find({ hash: { $in: hashes.slice(i, i + BATCH) } }).toArray()) {
        if (!way.userId.equals(userId)) members.set(String(way.userId), way.userId);
      }
    }
    await this.lists.updateOne({ userId }, { $set: { members: [...members.values()] } });
  }
}
