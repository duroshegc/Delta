import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/location.dart';
import '../../core/providers.dart';
import '../auth/auth_provider.dart';
import 'profile_api.dart';
import 'profile_models.dart';
import 'verification_camera.dart';

class ProfileState {
  const ProfileState({
    this.profile,
    this.draft = const ProfileDraft(),
    this.loading = false,
    this.saving = false,
  });

  final Profile? profile;
  final ProfileDraft draft;
  final bool loading;
  final bool saving;

  ProfileState copyWith({
    Profile? profile,
    ProfileDraft? draft,
    bool? loading,
    bool? saving,
  }) {
    return ProfileState(
      profile: profile ?? this.profile,
      draft: draft ?? this.draft,
      loading: loading ?? this.loading,
      saving: saving ?? this.saving,
    );
  }
}

final devicePlaceProvider = Provider((ref) => findMyPlace);

final profileApiProvider = Provider<ProfileApi>((ref) {
  return ProfileApi(ref.watch(apiClientProvider));
});

final profileProvider = NotifierProvider<ProfileNotifier, ProfileState>(ProfileNotifier.new);

class ProfileNotifier extends Notifier<ProfileState> {
  @override
  ProfileState build() {
    // Rebuild with empty state whenever the signed-in account changes, so one
    // account never sees another account's data.
    ref.watch(authProvider.select((auth) => auth.user?.id));
    return const ProfileState();
  }

  void setDraft(ProfileDraft patch) {
    state = state.copyWith(
      draft: state.draft.copyWith(
        displayName: patch.displayName,
        birthDate: patch.birthDate,
        gender: patch.gender,
        interestedIn: patch.interestedIn,
        intent: patch.intent,
        bio: patch.bio,
        interests: patch.interests,
        languages: patch.languages,
        prompts: patch.prompts,
        ageRange: patch.ageRange,
        distanceKm: patch.distanceKm,
        dealbreakers: patch.dealbreakers,
      ),
    );
  }

  Future<void> load() async {
    state = state.copyWith(loading: true);
    try {
      final profile = await ref.read(profileApiProvider).getMine();
      state = state.copyWith(profile: profile, loading: false);
    } catch (_) {
      state = state.copyWith(loading: false);
    }
  }

  /// Shares the member's location. Throws a [LocationException] if it can't.
  Future<void> shareLocation({bool requireCountry = false}) async {
    final owner = state.profile?.userId;
    final place = await ref.read(devicePlaceProvider)();
    if (!ref.mounted || owner != state.profile?.userId) {
      throw const LocationException(LocationProblem.unavailable);
    }
    if (requireCountry && place.country == null) {
      throw const LocationException(LocationProblem.unavailable);
    }
    final updated = await ref.read(profileApiProvider).updatePlace(place);
    if (!ref.mounted || updated == null || owner != state.profile?.userId) {
      throw const LocationException(LocationProblem.unavailable);
    }
    state = state.copyWith(profile: updated);
  }

  /// Follows members who travel, without ever prompting them. Returns whether
  /// the location changed.
  Future<bool> refreshLocation() async {
    final before = state.profile;
    if (before == null) return false;
    try {
      final place = await ref.read(devicePlaceProvider)(quietly: true);
      if (!ref.mounted || state.profile != before) return false;
      final moved = before.latitude != place.latitude || before.longitude != place.longitude ||
          (place.country != null && before.country != place.country);
      if (!moved) return false;
      final updated = await ref.read(profileApiProvider).updatePlace(place);
      if (!ref.mounted || state.profile != before || updated == null) return false;
      state = state.copyWith(profile: updated);
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> travel(MemberPlace? place, int cost, String requestId) async {
    final owner = state.profile?.userId;
    final updated = await ref.read(profileApiProvider).setTravel(place, cost, requestId);
    if (!ref.mounted || state.profile?.userId != owner) return;
    if (updated == null) throw Exception('Refresh your profile to check Travel Mode.');
    state = state.copyWith(profile: updated);
  }

  Future<void> saveInterests(List<String> topics) => _saveList(ProfileDraft(interests: topics));

  Future<void> saveLanguages(List<String> codes) => _saveList(ProfileDraft(languages: codes));

  Future<void> _saveList(ProfileDraft patch) async {
    final userId = state.profile?.userId;
    state = state.copyWith(saving: true);
    try {
      final updated = await ref.read(profileApiProvider).update(patch);
      if (!ref.mounted || state.profile?.userId != userId) return;
      if (updated == null) throw Exception('Could not refresh your profile');
      state = state.copyWith(profile: updated, draft: state.draft.copyWith(interests: updated.interests, languages: updated.languages));
    } finally {
      if (ref.mounted && state.profile?.userId == userId) state = state.copyWith(saving: false);
    }
  }

  Future<void> save() async {
    state = state.copyWith(saving: true);
    try {
      final merged = ProfileDraft(
        displayName: state.draft.displayName ?? state.profile?.displayName,
        birthDate: state.draft.birthDate ?? state.profile?.birthDate,
        gender: state.draft.gender ?? state.profile?.gender,
        interestedIn: state.draft.interestedIn ?? state.profile?.interestedIn,
        intent: state.draft.intent ?? state.profile?.intent,
        bio: state.draft.bio ?? state.profile?.bio,
        interests: state.draft.interests ?? state.profile?.interests,
        languages: state.draft.languages ?? state.profile?.languages,
        prompts: state.draft.prompts ?? state.profile?.prompts,
        ageRange: state.draft.ageRange,
        distanceKm: state.draft.distanceKm,
        dealbreakers: state.draft.dealbreakers,
      );
      final updated = await ref.read(profileApiProvider).update(merged);
      state = state.copyWith(
        profile: updated,
        draft: const ProfileDraft(),
        saving: false,
      );
      if (updated != null && updated.isOnboardingComplete) {
        ref.read(authProvider.notifier).setProfileComplete(true);
      }
    } catch (_) {
      state = state.copyWith(saving: false);
      rethrow;
    }
  }

  Future<void> uploadPhoto({
    required List<int> bytes,
    required String fileName,
  }) async {
    final currentPhotos = state.profile?.photos ?? const [];
    await ref.read(profileApiProvider).uploadPhoto(
          bytes: bytes,
          fileName: fileName,
          position: currentPhotos.length,
        );
    await load();
  }

  /// Our team can decide at any time, so look again until they have.
  Future<void> refreshVerification() async {
    if (state.profile?.verification == Verification.pending) await load();
  }

  Future<VerificationTask> startVerification() => ref.read(profileApiProvider).startVerification();

  Future<void> sendVerification(
    FilmedVideo film, {
    required String challengeId,
    required int seconds,
  }) async {
    await ref
        .read(profileApiProvider)
        .sendVerification(film, challengeId: challengeId, seconds: seconds);
    if (ref.mounted) await load();
  }

  Future<void> removePhoto(String photoId) async {
    await ref.read(profileApiProvider).removePhoto(photoId);
    await load();
  }
}
