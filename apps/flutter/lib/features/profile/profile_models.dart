const genderLabels = <String, String>{
  'female': 'Woman',
  'male': 'Man',
  'nonbinary': 'Non-binary',
  'other': 'Other',
};

/// For "I would like to meet".
const genderPluralLabels = <String, String>{
  'female': 'Women',
  'male': 'Men',
  'nonbinary': 'Non-binary people',
  'other': 'Others',
};

const intentLabels = <String, String>{
  'serious': 'Long-term',
  'casual': 'Short-term',
  'friendship': 'Friends',
  'networking': 'Networking',
};

/// Must match PROMPT_QUESTIONS in apps/backend/src/types/profile.ts.
const promptQuestions = <String>[
  'My ideal first date',
  "I'm looking for someone who",
  'My perfect weekend',
  "I'm passionate about",
  'My hidden talent',
  'The way to my heart',
  "I'm weirdly attracted to",
  'My simple pleasures',
  'I geek out on',
  'My go-to karaoke song',
  "I'm overly competitive about",
  'The best way to ask me out',
  'My most controversial opinion',
  'I want someone who',
  'My love language is',
];

const promptCount = 3;
const minPhotos = 2;
const minInterests = 3;
const maxInterests = 10;
const minTextLength = 10;

class ProfilePrompt {
  const ProfilePrompt({required this.question, required this.answer});

  final String question;
  final String answer;
}

/// Others only see a photo once Delta has approved it.
enum PhotoReview {
  waiting,
  approved,
  rejected;

  factory PhotoReview.fromApi(Object? status) => switch (status) {
        'approved' => approved,
        'rejected' => rejected,
        _ => waiting,
      };
}

class ProfilePhoto {
  const ProfilePhoto({
    required this.id,
    required this.url,
    required this.position,
    this.review = PhotoReview.approved,
  });

  final String id;
  final String url;
  final int position;
  final PhotoReview review;
}

/// What the member is asked to do on camera.
class VerificationTask {
  const VerificationTask({required this.id, required this.steps});

  final String id;
  final List<String> steps;
}

/// Whether someone compared a video with the photos, and what they found.
enum Verification {
  none,
  pending,
  verified,
  rejected;

  static Verification fromApi(Object? value) =>
      values.firstWhere((v) => v.name == value, orElse: () => none);
}

class Profile {
  const Profile({
    required this.userId,
    required this.displayName,
    required this.birthDate,
    this.gender,
    this.interestedIn = const [],
    this.intent,
    this.bio = '',
    this.interests = const [],
    this.languages = const [],
    this.photos = const [],
    this.prompts = const [],
    this.visible = false,
    this.verification = Verification.none,
    this.city,
    this.country,
    this.destination,
    this.travelUntil,
    this.boostUntil,
    this.revealUntil,
    this.filtersUntil,
    this.plan,
    this.planUntil,
    this.freeBoost = false,
    this.ageMin = 18,
    this.ageMax = 100,
    this.distanceKm = 50,
    this.dealbreakers = const [],
    this.latitude,
    this.longitude,
  });

  final String userId;
  final String displayName;
  final String birthDate;
  final String? gender;
  final List<String> interestedIn;
  final String? intent;
  final String bio;
  final List<String> interests;

  /// Codes, see shared/languages.dart. Empty until the member says.
  final List<String> languages;
  final List<ProfilePhoto> photos;
  final List<ProfilePrompt> prompts;
  final bool visible;
  final Verification verification;
  final String? city;
  final String? country;
  final String? destination;
  final DateTime? travelUntil;

  /// Bought in Discover, and running until then.
  final DateTime? boostUntil;
  final DateTime? revealUntil;
  final DateTime? filtersUntil;

  /// plus or pro
  final String? plan;
  final DateTime? planUntil;

  /// The weekly boost of Delta Pro is still there.
  final bool freeBoost;
  bool get hasPlan => plan != null && (planUntil?.isAfter(DateTime.now()) ?? false);
  bool get isPro => hasPlan && plan == 'pro';
  bool get hasTravelPass => travelUntil?.isAfter(DateTime.now()) ?? false;
  String? get visiting => hasTravelPass ? destination : null;
  final int ageMin;
  final int ageMax;
  final int distanceKm;
  final List<String> dealbreakers;

  /// Null until the member shares their location.
  final double? latitude;
  final double? longitude;

  bool get verified => verification == Verification.verified;

  bool get hasLocation => latitude != null && longitude != null;

  /// What the backend still needs before it shows this profile to anyone.
  /// Mirrors isProfileComplete in apps/backend/src/lib/profile-service.ts.
  List<String> get missingForVisibility => [
        if (photos.length < minPhotos) 'Add at least $minPhotos photos',
        if (bio.trim().length < minTextLength) 'Write a bio of $minTextLength+ characters',
        if (interests.length < minInterests) 'List at least $minInterests interests',
        if (prompts.length != promptCount) 'Answer $promptCount prompts',
      ];

  bool get isOnboardingComplete =>
      displayName.trim().isNotEmpty &&
      birthDate.trim().isNotEmpty &&
      gender != null &&
      intent != null &&
      interestedIn.isNotEmpty;
}

class ProfileDraft {
  const ProfileDraft({
    this.displayName,
    this.birthDate,
    this.gender,
    this.interestedIn,
    this.intent,
    this.bio,
    this.interests,
    this.languages,
    this.prompts,
    this.ageRange,
    this.distanceKm,
    this.dealbreakers,
  });

  final String? displayName;
  final String? birthDate;
  final String? gender;
  final List<String>? interestedIn;
  final String? intent;
  final String? bio;
  final List<String>? interests;
  final List<String>? languages;
  final List<ProfilePrompt>? prompts;
  final ({int min, int max})? ageRange;
  final int? distanceKm;
  final List<String>? dealbreakers;

  ProfileDraft copyWith({
    String? displayName,
    String? birthDate,
    String? gender,
    List<String>? interestedIn,
    String? intent,
    String? bio,
    List<String>? interests,
    List<String>? languages,
    List<ProfilePrompt>? prompts,
    ({int min, int max})? ageRange,
    int? distanceKm,
    List<String>? dealbreakers,
  }) {
    return ProfileDraft(
      displayName: displayName ?? this.displayName,
      birthDate: birthDate ?? this.birthDate,
      gender: gender ?? this.gender,
      interestedIn: interestedIn ?? this.interestedIn,
      intent: intent ?? this.intent,
      bio: bio ?? this.bio,
      interests: interests ?? this.interests,
      languages: languages ?? this.languages,
      prompts: prompts ?? this.prompts,
      ageRange: ageRange ?? this.ageRange,
      distanceKm: distanceKm ?? this.distanceKm,
      dealbreakers: dealbreakers ?? this.dealbreakers,
    );
  }
}
