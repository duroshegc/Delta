export type AdminRole =
  | "super_admin"
  | "admin"
  | "trust_safety_manager"
  | "moderator"
  | "support"
  | "finance"
  | "analyst";

export type Tone = "accent" | "live" | "success" | "danger" | "warning" | "delt" | "neutral" | "info";

export type MetricBreakdown = {
  label: string;
  value: number;
  detail?: string;
};

export type TrendPoint = {
  label: string;
  users: number;
  reports: number;
  sessions: number;
  revenue: number;
};

/** Null where there is not enough to go by yet. Rates are between 0 and 1. */
type Known = number | null;

type RankingResult = {
  total?: number;
  goodRate: Known;
  likeRate?: Known;
  badRate: Known;
  returnRate: Known;
};

type SignalTrial = { status: "waiting" | "on" | "stopped"; used: RankingResult; control: RankingResult };

export type Ranking = {
  /** "stopped": the learned one did worse for members, so it is held back */
  status: "standard" | "learned" | "stopped";
  trainedAt: string | null;
  examples: number;
  standardAccuracy: Known;
  learnedAccuracy: Known;
  learned: RankingResult;
  control: RankingResult;
  /** Missing from an older API */
  related?: SignalTrial;
  reciprocal?: SignalTrial;
  conversation?: SignalTrial;
  /** Weights of one's own, for members whose choices say enough */
  personal?: SignalTrial;
  /** Current and baseline policy for groups whose results an average can hide */
  segments?: {
    name: "new" | "established" | "smallPool" | "largePool";
    members: { current: number; baseline: number };
    current: Known;
    baseline: Known;
    verdict: "better" | "worse" | "unclear";
  }[] | null;
  topThree?: { members: number; standard: number; learned: number } | null;
  policy?: Record<"baseline" | "current", {
    total: number; good: number; abandoned: number; unanswered: number; waitP90: Known;
  }> | null;
  frontViews?: { viewed: number; good: number } | null;
  /** Only for discovery. Waits until it predicts better than chance. */
  taste?: SignalTrial;
  /** Only for discovery. The photo that gets the most likes comes first. */
  bestPhoto?: SignalTrial;
  /** Only for discovery. Whether two people chat at a similar pace. */
  rhythm?: SignalTrial;
  /** Only for discovery. Fewer look-alikes of cards that were not liked. */
  fatigue?: SignalTrial;
};

export type Analytics = {
  growth: {
    users: number;
    profiles: number;
    dau: number;
    wau: number;
    mau: number;
    signupsToday: number;
    signupsWeek: number;
    profileCompletionRate: Known;
    verificationRate: Known;
    retentionD1: Known;
    retentionD7: Known;
    retentionD30: Known;
    regions: MetricBreakdown[];
  };
  datingFunnel: {
    likes: number;
    matches: number;
    chatsStarted: number;
    matchRate: Known;
    replyRate: Known;
    steps: MetricBreakdown[];
  };
  ranking: {
    discovery: Ranking;
    calls: Ranking;
    relatedInterests?: { profiles: number; strongest: [string, string][] };
    taste?: { accuracy: Known; members: number; likes: number };
    reminders?: SignalTrial & { members: number };
    comebacks?: SignalTrial & { members: number; offRate: { used: Known; control: Known } };
    yourTurn?: SignalTrial & { chats: number; learned: boolean; wentOnRate: { used: Known; control: Known } };
    dailyPicks?: SignalTrial & { seen: number; chatRate: Known };
    chatStarters?: SignalTrial & { offers: number; best: { id: string; rate: number }[] };
  };
  bestHour?: {
    timeZone: string;
    members: number;
    hours: { hour: number; share: number; paidCalls: number }[];
    current: number | null;
    busiest: number | null;
    advice: "waiting" | "good" | "move";
  };
  liveMatchFunnel: {
    sessions: number;
    searches: number;
    matchSuccessRate: Known;
    participantMinutes30d: number;
    averageWaitSeconds: Known;
    averageDurationSeconds: Known;
    reportRate: Known;
  };
  revenue: {
    today: number;
    week: number;
    month: number;
    year: number;
    purchases: number;
    purchasedTokens: number;
    deltsInWallets: number;
    deltsReserved: number;
    buyerRate: Known;
    repeatBuyerRate: Known;
    byPackage: MetricBreakdown[];
    /** In the last 30 days */
    refunds: number;
    refunded: number;
    owingMembers: number;
    subscribers: number;
    subscribersLeaving: number;
    byPlan: MetricBreakdown[];
  };
  safety: {
    reports: number;
    openReports: number;
    banned: number;
    suspended: number;
    repeatOffenders: number;
    categoryBreakdown: MetricBreakdown[];
  };
  /** Of the server that answered, since it started */
  operational: {
    since: string;
    requests: number;
    p50: Known;
    p95: Known;
    p99: Known;
    errorRate: Known;
    endpointErrors: MetricBreakdown[];
  };
  rightNow: {
    searching: number;
    calls: number;
    photosWaiting: number;
    selfiesWaiting: number;
    openAppeals: number;
    possibleScams: number;
    callChecks: number;
  };
  trends: TrendPoint[];
  topInterests: MetricBreakdown[];
};

export type UserStatus = "active" | "suspended" | "banned" | "deleted";
export type VerificationStatus = "none" | "pending" | "verified" | "rejected";
export type RiskLevel = "new" | "trusted" | "verified" | "restricted" | "low" | "medium" | "high" | "critical";

export type InternalNote = {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  /** A warning went to the member, a note stays with staff. */
  kind?: "note" | "warning";
};

export type AdminUser = {
  id: string;
  email: string;
  phone: string;
  name: string;
  age: number;
  location: string;
  region: string;
  status: UserStatus;
  emailVerified: boolean;
  phoneVerified: boolean;
  verificationStatus: VerificationStatus;
  trustScore: number;
  riskLevel: RiskLevel;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string;
  subscription: "free" | "plus" | "pro";
  profile: {
    bio: string;
    intent: string;
    interests: string[];
    media: string[];
    prompts: Array<{ prompt: string; answer: string }>;
  };
  restrictions: {
    shadowRestricted: boolean;
    canLiveMatch: boolean;
    canMessage: boolean;
    canLike: boolean;
    requiresVerification: boolean;
  };
  wallet: {
    balance: number;
    paidBalance: number;
    bonusBalance: number;
    reservedBalance: number;
    lifetimePurchased: number;
    lifetimeSpent: number;
  };
  reportsFiled: string[];
  reportsAgainst: string[];
  matches: Array<{ id: string; partnerName: string; createdAt: string; status: string }>;
  liveSessions: string[];
  blocks: Array<{ userId: string; reason: string; createdAt: string }>;
  devices: Array<{ id: string; platform: string; ip: string; location: string; lastSeenAt: string; risk: RiskLevel }>;
  notes: InternalNote[];
};

/** What an admin did, and why */
export type HistoryEntry = { label: string; actor: string; createdAt: string; reason?: string };

export type ReportSeverity = "low" | "medium" | "high" | "critical";
export type ReportStatus = "open" | "in_review" | "resolved" | "dismissed";

export type AdminReport = {
  id: string;
  reporterUserId: string;
  reportedUserId: string;
  reporterName: string;
  /** Names of other accounts on the same phone that reported the same member */
  samePhone?: string[];
  reportedName: string;
  category: string;
  severity: ReportSeverity;
  status: ReportStatus;
  priority: number;
  assignedTo: string;
  description: string;
  evidenceMediaIds: string[];
  context: {
    liveSessionId?: string;
    conversationId?: string;
    messages: Array<{
      author: string;
      body: string;
      createdAt: string;
      media?: Array<{ url: string; mediaType: MediaReviewItem["mediaType"] }>;
    }>;
  };
  /** Passed on to the CyberTipline of NCMEC */
  ncmec?: { number: string; at: string };
  /** From where the reported member signed in, the newest first. Only on critical reports. */
  signIns?: Array<{ ip: string; at: string }>;
  /** What was deleted since, kept for this report */
  kept?: {
    account?: {
      name?: string;
      email?: string;
      phone?: string;
      dateOfBirth?: string;
      gender?: string;
      place: string;
      bio?: string;
      prompts?: Array<{ question: string; answer: string }>;
      joinedAt?: string;
      deletedAt: string;
    };
    media: Array<{ url: string; mediaType: MediaReviewItem["mediaType"]; keptAt: string }>;
  };
  timeline: HistoryEntry[];
  notes: InternalNote[];
  slaDueAt: string;
  createdAt: string;
  updatedAt: string;
};

export type ModerationCase = {
  id: string;
  reportId: string;
  targetUserId: string;
  reporterUserId: string;
  category: string;
  severity: ReportSeverity;
  status: "new" | "assigned" | "under_review" | "resolved" | "appeal";
  assignedTo: string;
  slaDueAt: string;
  template: string;
  appealStatus: "none" | "requested" | "approved" | "rejected";
  history: HistoryEntry[];
  notes: InternalNote[];
  createdAt: string;
  updatedAt: string;
};

export type LiveSession = {
  _id?: string;
  sessionId: string;
  roomName: string;
  participants: string[];
  participantNames: string[];
  status: "created" | "waiting" | "active" | "completed" | "cancelled" | "timeout";
  billingStatus: "reserved" | "settled" | "refunded" | "failed";
  region: string;
  intent: string;
  interest: string;
  durationSeconds: number;
  chargeDelt: number;
  reported: boolean;
  disconnectReason: string;
  connectionQuality: Array<{ userId: string; score: number; packetLoss: number; jitterMs: number }>;
  reports: string[];
  events: Array<{ type: string; actor?: string; createdAt: string; detail: string }>;
  notes: InternalNote[];
  startedAt?: string;
  endedAt?: string;
  createdAt: string;
};

/** Another account with the same photo */
export type PhotoOwner = {
  userId: string;
  name: string;
  verified: boolean;
  /** Suspended or banned */
  closed: boolean;
  hadItFirst: boolean;
  url: string;
  /** The photo it is the same as */
  copyOf: string;
};

export type ScamRisk = {
  userId: string;
  userName: string;
  verified: boolean;
  score: number;
  signs: Array<{ code: string; text: string; points: number }>;
  /** What they wrote that counted */
  messages: Array<{ text: string; createdAt: string }>;
  samePhotos: PhotoOwner[];
  updatedAt: string;
};

/** A picture that a phone took of its own camera on a call, as it may show nudity */
export type CallCheck = {
  id: string;
  userId: string;
  userName: string;
  /** Who they were talking to */
  otherName: string;
  sessionId: string;
  /** How sure the phone was, from 0 to 1 */
  score: number;
  url: string;
  createdAt: string;
};

export type MediaReviewItem = {
  id: string;
  userId: string;
  userName: string;
  mediaType: "profile_image" | "profile_video" | "verification_selfie" | "verification_video" | "chat_image" | "chat_video" | "chat_audio" | "report_evidence" | "call_check";
  status: "pending" | "approved" | "rejected" | "flagged" | "under_review";
  source: string;
  /** A CSS background */
  thumbnail: string;
  /** The photo or video itself */
  url?: string;
  submittedAt: string;
  notes: InternalNote[];
  /** The member's other profile photos, to compare with */
  otherPhotos: string[];
  /** What they were asked to do in a verification video, in order */
  steps?: string[];
  sameOn: PhotoOwner[];
  /** Already has the badge */
  verifiedMember?: boolean;
  guideline: string;
};

export type TrustScoreRecord = {
  userId: string;
  userName: string;
  score: number;
  riskLevel: RiskLevel;
  restrictions: AdminUser["restrictions"];
  factors: Array<{ label: string; impact: number; detail: string }>;
  history: Array<{ label: string; delta: number; createdAt: string }>;
  triggers: Array<{ label: string; enabled: boolean; threshold: number }>;
};

export type WalletSummary = {
  userId: string;
  userName: string;
  balance: number;
  paidBalance: number;
  bonusBalance: number;
  reservedBalance: number;
  lifetimePurchased: number;
  lifetimeSpent: number;
  failedSettlements: number;
  disputedCharges: number;
  transactions: WalletTransaction[];
};

export type WalletTransaction = {
  id: string;
  userId: string;
  type: string;
  amount: number;
  status: "completed" | "pending" | "failed" | "disputed" | "refunded";
  feature: string;
  createdAt: string;
};

export type AuditLog = {
  id: string;
  actor: string;
  target: string;
  action: string;
  resourceType: string;
  reason: string;
  ip: string;
  device: string;
  createdAt: string;
};

export type AdminAccount = {
  id: string;
  name: string;
  email: string;
  role: AdminRole;
  status: "active" | "revoked" | "invited";
  mfaEnabled: boolean;
  lastActiveAt: string;
};

export type Appeal = {
  id: string;
  userId: string;
  userName: string;
  accountStatus: "suspended" | "banned";
  message: string;
  status: "open" | "approved" | "rejected";
  decidedBy: string;
  answer: string;
  createdAt: string;
  updatedAt: string;
};

/** An article on the website, in Markdown */
export type BlogPost = {
  id: string;
  slug: string;
  title: string;
  description: string;
  body: string;
  status: "draft" | "published";
  publishedAt?: string;
  updatedAt: string;
};

/** The rules the API works by. Changing them takes a new version of the API. */
export type SystemSettings = {
  likes: { weekday: number; weekend: number };
  delts: { welcome: number; weekly: number; weeklyUpTo: number };
  calls: { freeFirstDay: number; freeDaily: number; extra: number; powerHour: string | null };
  perks: Record<string, number>;
  packages: Array<{ name: string; delts: number; priceUsd: number }>;
  trust: Array<{ label: string; below: number }>;
  rateLimits: Array<{ key: string; max: number; windowSeconds: number }>;
};

export type AdminDataset = {
  analytics: Analytics;
  users: AdminUser[];
  reports: AdminReport[];
  cases: ModerationCase[];
  sessions: LiveSession[];
  media: MediaReviewItem[];
  trustScores: TrustScoreRecord[];
  scamRisks: ScamRisk[];
  callChecks: CallCheck[];
  wallets: WalletSummary[];
  auditLogs: AuditLog[];
  adminAccounts: AdminAccount[];
  appeals: Appeal[];
  settings: SystemSettings;
};
