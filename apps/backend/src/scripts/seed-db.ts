#!/usr/bin/env bun

/**
 * Adds realistic demo members for local development.
 *
 *   bun run db:seed                          add (or reset) the demo members
 *   bun run db:seed --for you@example.com    also give that account likes, matches and chats
 *   bun run db:seed --photos http://host/dir load <photo id>.jpg from there instead of Unsplash
 *
 * Only runs with APP_ENV=development, and only ever deletes the demo members
 * it created itself. The photos are Unsplash stock photos: fine for
 * development, not for store screenshots or a live service.
 */

import { ObjectId, type Db } from "mongodb";
import { parseArgs } from "node:util";
import { connectDatabase, disconnectDatabase, getDatabase } from "../config/database";
import { env } from "../config/env";
import { ChatService } from "../lib/chat-service";
import { MatchingService } from "../lib/matching-service";
import { hashPassword } from "../lib/password";
import { calculateAge, calculateProfileCompletion } from "../lib/profile-service";
import { WalletService } from "../lib/wallet-service";
import { COLLECTIONS, type DatingIntent } from "../types/database";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";

const PASSWORD = "DeltaDemo1!";
const EMAIL_DOMAIN = "demo.delta.test";
const MINUTE = 60_000;

interface DemoMember {
  name: string;
  gender: "female" | "male";
  born: string;
  intent: DatingIntent;
  bio: string;
  interests: string[];
  prompts: [string, string][];
  photos: string[];
  verified?: boolean;
  /** Offset from downtown Austin, in degrees. */
  at: [number, number];
}

const MEMBERS: DemoMember[] = [
  {
    name: "Marcus",
    gender: "male",
    born: "1993-04-18",
    intent: "serious",
    bio: "Pediatric nurse, Sunday cook, reluctant morning runner. I make a very good brisket and a very average margarita.",
    interests: ["Cooking", "Running", "Live music", "Food"],
    prompts: [
      ["My ideal first date", "Tacos on South Congress, then a long walk until one of us gets cold."],
      ["The way to my heart", "Ask how my shift went and actually want the long answer."],
      ["My simple pleasures", "First coffee on the porch before anyone else is awake."],
    ],
    photos: ["1507003211169-0a1dd7228f2d", "1504674900247-0877df9cc836", "1493225457124-a3eb161ffa5f"],
    verified: true,
    at: [0.012, -0.02],
  },
  {
    name: "Theo",
    gender: "male",
    born: "1997-09-02",
    intent: "casual",
    bio: "Sound engineer by night, vinyl hoarder by day. If there is a small venue in this city, I have carried an amp into it.",
    interests: ["Music", "Live music", "Coffee", "Photography"],
    prompts: [
      ["I geek out on", "Room acoustics. I will clap in empty buildings and I'm not sorry."],
      ["My go-to karaoke song", "Dancing On My Own, with full commitment and no range."],
      ["My perfect weekend", "Record fair, late lunch, somebody's backyard show."],
    ],
    photos: ["1539571696357-5a69c17a67c6", "1511671782779-c97d3d27a1d4", "1470229722913-7c0e2dbbafd3"],
    at: [0.005, 0.015],
  },
  {
    name: "Arjun",
    gender: "male",
    born: "1995-01-27",
    intent: "serious",
    bio: "Civil engineer who designs bridges and then hikes under them. Looking for someone to share trail snacks with.",
    interests: ["Hiking", "Travel", "Photography", "Books"],
    prompts: [
      ["I'm looking for someone who", "Says yes to a 6am trailhead and also to a nap at noon."],
      ["My hidden talent", "I can fold a paper map correctly on the first try."],
      ["My love language is", "Sending you a pin of somewhere we should go."],
    ],
    photos: ["1492562080023-ab3db95bfbce", "1464822759023-fed622ff2c3b", "1476514525535-07fb3b4ae5f1"],
    verified: true,
    at: [-0.03, 0.01],
  },
  {
    name: "Diego",
    gender: "male",
    born: "1994-06-11",
    intent: "serious",
    bio: "Furniture maker. My apartment is mostly chairs. Tell me about the best meal you've ever had.",
    interests: ["Art", "Design", "Food", "Travel"],
    prompts: [
      ["I'm passionate about", "Things that are built to be repaired instead of replaced."],
      ["My most controversial opinion", "Breakfast tacos are better at dinner."],
      ["The best way to ask me out", "Name a place and a time. I'll be there ten minutes early."],
    ],
    photos: ["1506794778202-cad84cf45f1d", "1513364776144-60967b0f800f"],
    at: [0.02, 0.03],
  },
  {
    name: "Julian",
    gender: "male",
    born: "1992-11-30",
    intent: "serious",
    bio: "High school history teacher and debate coach. Yes, I will fact-check the trivia host. Dog dad to Biscuit.",
    interests: ["Books", "Dogs", "Trivia", "Coffee"],
    prompts: [
      ["I'm overly competitive about", "Pub trivia. I have a laminated team name card."],
      ["My perfect weekend", "Farmers market, dog park, a paperback I won't finish."],
      ["I want someone who", "Laughs at the joke and then improves it."],
    ],
    photos: ["1500648767791-00dcc994a43e", "1587300003388-59208cc962cb", "1512820790803-83ca734da794"],
    verified: true,
    at: [-0.015, -0.025],
  },
  {
    name: "Malik",
    gender: "male",
    born: "1991-03-08",
    intent: "friendship",
    bio: "Architect, new in town from Chicago. Building a list of rooftops with a good view. Suggestions welcome.",
    interests: ["Design", "Photography", "Travel", "Cycling"],
    prompts: [
      ["My simple pleasures", "A quiet city early in the morning and a new roll of film."],
      ["I geek out on", "Stairwells. The good ones deserve more attention."],
      ["I'm looking for someone who", "Knows this city and will let me ask too many questions."],
    ],
    photos: ["1521119989659-a83eee488004", "1517649763962-0c623066013b"],
    at: [0.001, -0.008],
  },
  {
    name: "Sofia",
    gender: "female",
    born: "1996-07-14",
    intent: "serious",
    bio: "Physical therapist with a loud laugh. Weeknights are for pottery class, weekends are for anywhere with water.",
    interests: ["Swimming", "Art", "Travel", "Food"],
    prompts: [
      ["My ideal first date", "Something with our hands: dumplings, clay, mini golf."],
      ["The way to my heart", "Remember the name of my sister's cat. It's Kevin."],
      ["My hidden talent", "I can guess which knee hurts from how you walk."],
    ],
    photos: ["1494790108377-be9c29b29330", "1507525428034-b723cf961d3e"],
    verified: true,
    at: [0.018, -0.012],
  },
  {
    name: "Amara",
    gender: "female",
    born: "1994-12-05",
    intent: "serious",
    bio: "Museum curator. I read every placard, so budget extra time. Weak spot for jazz bars and good lighting.",
    interests: ["Art", "Music", "Books", "Design"],
    prompts: [
      ["I geek out on", "Textiles. Ask me about indigo and clear your schedule."],
      ["My love language is", "Walking slowly through a gallery without checking the time."],
      ["I want someone who", "Has a favorite painting, even if it's a strange one."],
    ],
    photos: ["1531123897727-8f129e1688ce", "1513364776144-60967b0f800f"],
    verified: true,
    at: [-0.006, 0.02],
  },
  {
    name: "Hannah",
    gender: "female",
    born: "1998-05-21",
    intent: "casual",
    bio: "Grad student studying rivers. Usually muddy. Will absolutely stop to pet your dog.",
    interests: ["Hiking", "Dogs", "Camping", "Coffee"],
    prompts: [
      ["My perfect weekend", "A tent, a creek, no signal, too many marshmallows."],
      ["My most controversial opinion", "Trail mix without chocolate is just birdseed."],
      ["My simple pleasures", "Clean socks after a long field day."],
    ],
    photos: ["1517841905240-472988babdf9", "1501785888041-af3ef285b470", "1587300003388-59208cc962cb"],
    at: [-0.025, -0.01],
  },
  {
    name: "Priya",
    gender: "female",
    born: "1995-10-19",
    intent: "serious",
    bio: "Product designer, spin class regular, terrible at board games but always asks to play.",
    interests: ["Design", "Fitness", "Coffee", "Board games"],
    prompts: [
      ["I'm overly competitive about", "Finding the best flat white in any neighborhood."],
      ["The best way to ask me out", "Send me a menu and ask what we're ordering."],
      ["I'm passionate about", "Making confusing things feel obvious."],
    ],
    photos: ["1488426862026-3ee34a7d66df", "1495474472287-4d71bcdd2085", "1571019613454-1cb2f99b2d8b"],
    at: [0.009, 0.004],
  },
  {
    name: "Claire",
    gender: "female",
    born: "1993-02-23",
    intent: "friendship",
    bio: "Pastry chef, so my alarm goes off at 4am. Looking for people who think 8pm is a reasonable bedtime.",
    interests: ["Baking", "Food", "Running", "Books"],
    prompts: [
      ["My hidden talent", "I can tell you what's missing from a sauce in one bite."],
      ["My ideal first date", "An early dinner. A truly early dinner."],
      ["The way to my heart", "Do the dishes without announcing it."],
    ],
    photos: ["1438761681033-6461ffad8d80", "1556911220-bff31c812dba"],
    verified: true,
    at: [0.03, 0.008],
  },
];

/** What each match has said so far, oldest first. "me" is the --for account. */
const CHATS: { with: string; minutesAgo: number; lines: ["me" | "them", string][] }[] = [
  {
    with: "Marcus",
    minutesAgo: 12,
    lines: [
      ["them", "Okay, important question first: flour or corn?"],
      ["me", "Corn. Is this a test?"],
      ["them", "It was, and you passed. There's a place on South Congress that makes them fresh."],
      ["me", "I've walked past it a hundred times and never gone in!"],
      ["them", "That has to change. Are you free Saturday around 7?"],
    ],
  },
  {
    with: "Julian",
    minutesAgo: 60 * 26,
    lines: [
      ["me", "Biscuit is an excellent name for a dog."],
      ["them", "He earned it. He stole four of them on the day I brought him home."],
      ["me", "A dog with a criminal record, I like him already."],
    ],
  },
  { with: "Sofia", minutesAgo: 95, lines: [["them", "Your weekend sounds a lot like mine. What are you reading right now?"]] },
  { with: "Priya", minutesAgo: 60 * 5, lines: [["me", "So where is the best flat white, then?"], ["them", "I can't just give that away. You'll have to come and see."]] },
  { with: "Arjun", minutesAgo: 60 * 3, lines: [] },
  { with: "Amara", minutesAgo: 60 * 8, lines: [] },
];

async function removeDemoMembers(db: Db): Promise<void> {
  const users = await db
    .collection(COLLECTIONS.USERS)
    .find({ demo: true, email: { $regex: `@${EMAIL_DOMAIN.replaceAll(".", "\\.")}$` } })
    .toArray();
  const ids = users.map((user) => user._id);
  if (ids.length === 0) return;

  const conversations = await db
    .collection(COLLECTIONS.CONVERSATIONS)
    .find({ participants: { $in: ids } })
    .toArray();
  await db
    .collection(COLLECTIONS.MESSAGES)
    .deleteMany({ conversationId: { $in: conversations.map((c) => c._id) } });
  for (const name of [COLLECTIONS.CONVERSATIONS, COLLECTIONS.MATCHES]) {
    await db.collection(name).deleteMany({ participants: { $in: ids } });
  }
  for (const name of [COLLECTIONS.LIKES, COLLECTIONS.PASSES]) {
    await db
      .collection(name)
      .deleteMany({ $or: [{ fromUserId: { $in: ids } }, { toUserId: { $in: ids } }] });
  }
  for (const name of [COLLECTIONS.PROFILES, COLLECTIONS.MEDIA, COLLECTIONS.WALLETS]) {
    await db.collection(name).deleteMany({ userId: { $in: ids } });
  }
  await db.collection("sessions").deleteMany({ userId: { $in: ids } });
  await db.collection(COLLECTIONS.USERS).deleteMany({ _id: { $in: ids } });
}

async function addMember(
  db: Db,
  member: DemoMember,
  passwordHash: string,
  photoUrl: (id: string, width: number) => string,
): Promise<ObjectId> {
  const now = new Date();
  const userId = new ObjectId();
  const timestamps = { createdAt: now, updatedAt: now };

  await db.collection(COLLECTIONS.USERS).insertOne({
    _id: userId,
    email: `${member.name.toLowerCase()}@${EMAIL_DOMAIN}`,
    name: member.name,
    passwordHash,
    emailVerified: true,
    status: "active",
    role: "user",
    demo: true,
    ...timestamps,
  });

  const media: Media[] = member.photos.map((id) => ({
    _id: new ObjectId(),
    userId,
    fileId: `demo-${userId}-${id}`,
    url: photoUrl(id, 900),
    thumbnailUrl: photoUrl(id, 300),
    mediaType: "profile_image",
    mimeType: "image/jpeg",
    size: 150_000,
    width: 900,
    height: 1200,
    moderationStatus: "approved",
    ...timestamps,
  }));
  await db.collection<Media>(COLLECTIONS.MEDIA).insertMany(media);

  const dateOfBirth = new Date(member.born);
  const profile: Profile = {
    _id: new ObjectId(),
    userId,
    displayName: member.name,
    dateOfBirth,
    age: calculateAge(dateOfBirth),
    gender: member.gender,
    bio: member.bio,
    location: { type: "Point", coordinates: [-97.7431 + member.at[0], 30.2672 + member.at[1]] },
    city: "Austin",
    country: "US",
    intent: member.intent,
    lookingFor: ["male", "female", "non-binary"],
    ageRange: { min: 18, max: 100 },
    maxDistance: 100,
    interests: member.interests,
    languages: ["en"],
    prompts: member.prompts.map(([question, answer]) => ({ question, answer })),
    photos: media.map((m) => m._id),
    videos: [],
    verificationStatus: member.verified ? "verified" : "none",
    visibility: "active",
    completionScore: 0,
    lastActiveAt: now,
    ...timestamps,
  };
  profile.completionScore = calculateProfileCompletion(profile).total;
  await db.collection<Profile>(COLLECTIONS.PROFILES).insertOne(profile);
  await new WalletService(db).ensureWallet(userId);
  return userId;
}

async function addMatches(db: Db, email: string, ids: Map<string, ObjectId>): Promise<void> {
  const me = await db.collection(COLLECTIONS.USERS).findOne({ email: email.toLowerCase() });
  if (!me) throw new Error(`No account for ${email}. Sign up in the app first.`);
  if (!(await db.collection(COLLECTIONS.PROFILES).findOne({ userId: me._id, visibility: "active" }))) {
    throw new Error(`${email} is not visible yet. Finish the profile checklist in the app first.`);
  }

  const matching = new MatchingService(db);
  const chats = new ChatService(db);
  for (const chat of CHATS) {
    const them = ids.get(chat.with)!;
    await matching.sendLike(them, me._id, "like");
    await matching.sendLike(me._id, them, "like");
    const conversation = await db
      .collection(COLLECTIONS.CONVERSATIONS)
      .findOne({ participants: { $all: [me._id, them] } });
    if (!conversation || chat.lines.length === 0) continue;

    let sentAt = new Date();
    for (const [index, [from, text]] of chat.lines.entries()) {
      const minutesAgo = chat.minutesAgo + (chat.lines.length - 1 - index) * 4;
      sentAt = new Date(Date.now() - minutesAgo * MINUTE);
      const sender = from === "me" ? me._id : them;
      const message = await chats.sendMessage(sender, conversation._id, { text, mediaIds: [] });
      await db
        .collection(COLLECTIONS.MESSAGES)
        .updateOne({ _id: new ObjectId(message.id) }, { $set: { createdAt: sentAt, updatedAt: sentAt } });
    }
    const answered = chat.lines.at(-1)![0] === "me";
    await db.collection(COLLECTIONS.CONVERSATIONS).updateOne(
      { _id: conversation._id },
      {
        $set: {
          lastMessageAt: sentAt,
          updatedAt: sentAt,
          [`unreadCounts.${me._id}`]: answered ? 0 : 1,
        },
      },
    );
  }

  // These two have already liked the account, so liking them back is a match.
  for (const name of ["Theo", "Hannah"]) {
    await matching.sendLike(ids.get(name)!, me._id, "like");
  }

  await new WalletService(db).ensureWallet(me._id);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { for: { type: "string" }, photos: { type: "string" } },
  });
  if (env.APP_ENV !== "development") {
    throw new Error(`db:seed only runs with APP_ENV=development (it is "${env.APP_ENV}").`);
  }

  await connectDatabase();
  const db = getDatabase();
  const base = values.photos?.replace(/\/$/, "");
  const photoUrl = (id: string, width: number) =>
    base
      ? `${base}/${id}.jpg`
      : `https://images.unsplash.com/photo-${id}?w=${width}&h=${(width * 4) / 3}&fit=crop&crop=faces&q=75&fm=jpg`;

  await removeDemoMembers(db);
  const passwordHash = await hashPassword(PASSWORD);
  const ids = new Map<string, ObjectId>();
  for (const member of MEMBERS) {
    ids.set(member.name, await addMember(db, member, passwordHash, photoUrl));
  }
  if (values.for) await addMatches(db, values.for, ids);

  console.log(`Added ${MEMBERS.length} demo members (for example marcus@${EMAIL_DOMAIN}, password ${PASSWORD}).`);
  if (values.for) console.log(`Added matches and chats for ${values.for}.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase();
    process.exit();
  });
