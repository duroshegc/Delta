import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/location.dart';
import '../../core/providers.dart';
import '../auth/auth_provider.dart';
import 'profile_api.dart';
import 'profile_models.dart';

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
        prompts: patch.prompts,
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
  Future<void> shareLocation() async {
    final place = await findMyPlace();
    final updated = await ref.read(profileApiProvider).updatePlace(place);
    state = state.copyWith(profile: updated);
  }

  /// Follows members who travel, without ever prompting them. Returns whether
  /// the location changed.
  Future<bool> refreshLocation() async {
    final before = state.profile;
    if (before == null) return false;
    try {
      final place = await findMyPlace(quietly: true);
      const aboutTenKm = 0.1;
      final moved = !before.hasLocation ||
          (place.latitude - before.latitude!).abs() > aboutTenKm ||
          (place.longitude - before.longitude!).abs() > aboutTenKm;
      if (!moved) return false;
      final updated = await ref.read(profileApiProvider).updatePlace(place);
      state = state.copyWith(profile: updated);
      return true;
    } catch (_) {
      return false;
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
        prompts: state.draft.prompts ?? state.profile?.prompts,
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

  Future<void> sendSelfie(List<int> bytes) async {
    await ref.read(profileApiProvider).sendSelfie(bytes);
    await load();
  }

  Future<void> removePhoto(String photoId) async {
    await ref.read(profileApiProvider).removePhoto(photoId);
    await load();
  }
}
