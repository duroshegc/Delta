/** What staff write about and to members: notes, warnings and answers to appeals. */

import { ObjectId, type Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Appeal, StaffNote } from "../types/safety";
import { ConflictError, NotFoundError, ValidationError } from "../utils/errors";
import { AdminService } from "./admin-service";
import { PushService } from "./push-service";

type Mail = (email: string, text: string) => Promise<boolean>;

export class MemberCareService {
  constructor(private db: Db) {}

  private notes() {
    return this.db.collection<StaffNote>(COLLECTIONS.STAFF_NOTES);
  }

  private appeals() {
    return this.db.collection<Appeal>(COLLECTIONS.APPEALS);
  }

  private async member(userId: ObjectId) {
    const user = await this.db.collection(COLLECTIONS.USERS).findOne({ _id: userId });
    if (!user || user.status === "deleted") throw new NotFoundError("User");
    return user;
  }

  /** Only staff see notes. */
  async addNote(actorId: ObjectId, userId: ObjectId, body: string): Promise<void> {
    await this.member(userId);
    await this.write(actorId, userId, "note", body);
  }

  /** The member gets the text by email, so it has to be written to them. */
  async warn(actorId: ObjectId, userId: ObjectId, body: string, mail: Mail): Promise<void> {
    const user = await this.member(userId);
    if (!(await mail(user.email, body))) {
      throw new ConflictError("The email could not be sent, so the member was not warned");
    }
    await this.write(actorId, userId, "warning", body);
    new PushService(this.db).notify(userId, {
      kind: "account",
      title: "A message from the Delta team",
      body: "Please read the email we sent you.",
      route: "/profile/guidelines",
    });
  }

  private async write(actorId: ObjectId, userId: ObjectId, kind: StaffNote["kind"], body: string) {
    await this.notes().insertOne({
      _id: new ObjectId(),
      userId,
      authorId: actorId,
      kind,
      body,
      createdAt: new Date(),
    });
    await new AdminService(this.db).createAuditLog({
      actorId,
      targetUserId: userId,
      action: `admin.user.${kind}`,
      resourceType: "user",
      resourceId: userId.toString(),
      // A note can hold private details, which the log would keep for ever.
      metadata: { reason: kind === "warning" ? body : "Wrote a note" },
    });
  }

  /** Someone who cannot sign in any more asks us to look again. */
  async appeal(userId: ObjectId, message: string): Promise<void> {
    const user = await this.member(userId);
    if (user.status !== "suspended" && user.status !== "banned") {
      throw new ValidationError("Your account is not suspended. You can sign in.");
    }
    if (await this.appeals().findOne({ userId, status: "open" })) {
      throw new ConflictError("We already have your appeal and will answer by email");
    }
    const now = new Date();
    await this.appeals().insertOne({
      _id: new ObjectId(),
      userId,
      accountStatus: user.status,
      message,
      status: "open",
      createdAt: now,
      updatedAt: now,
    });
  }

  async listAppeals(limit: number) {
    const open = await this.appeals().find({ status: "open" }).sort({ createdAt: 1 }).limit(limit).toArray();
    const decided = await this.appeals()
      .find({ status: { $ne: "open" } })
      .sort({ updatedAt: -1 })
      .limit(50)
      .toArray();
    const items = [...open, ...decided];
    const names = await new AdminService(this.db).namesOf(
      items.flatMap((item) => [item.userId, item.decidedBy]),
    );
    return items.map((item) => ({
      id: item._id.toString(),
      userId: item.userId.toString(),
      userName: names.get(item.userId.toString()) || "",
      accountStatus: item.accountStatus,
      message: item.message,
      status: item.status,
      decidedBy: (item.decidedBy && names.get(item.decidedBy.toString())) || "",
      answer: item.answer ?? "",
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));
  }

  async decideAppeal(input: {
    actorId: ObjectId;
    actorRole: string;
    appealId: ObjectId;
    decision: "approved" | "rejected";
    /** Goes to the member as well */
    answer: string;
    mail: Mail;
  }): Promise<void> {
    const appeal = await this.appeals().findOneAndUpdate(
      { _id: input.appealId, status: "open" },
      {
        $set: {
          status: input.decision,
          answer: input.answer,
          decidedBy: input.actorId,
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );
    if (!appeal) throw new NotFoundError("Open appeal");
    const admin = new AdminService(this.db);
    if (input.decision === "approved") {
      try {
        await admin.updateUser({
          actorId: input.actorId,
          actorRole: input.actorRole,
          targetUserId: appeal.userId,
          status: "active",
          reason: `Appeal approved: ${input.answer}`,
        });
        await admin.dismissReportsBefore({
          actorId: input.actorId,
          actorRole: input.actorRole,
          userId: appeal.userId,
          before: appeal.createdAt,
          reason: `Appeal approved: ${input.answer}`,
        });
      } catch (error) {
        await this.appeals().updateOne({ _id: appeal._id }, { $set: { status: "open" } });
        throw error;
      }
    }
    await admin.createAuditLog({
      actorId: input.actorId,
      targetUserId: appeal.userId,
      action: `moderation.appeal.${input.decision}`,
      resourceType: "appeal",
      resourceId: appeal._id.toString(),
      metadata: { reason: input.answer },
    });
    const user = await this.member(appeal.userId);
    await input.mail(user.email, input.answer);
  }
}
