import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../../../shared/widgets/info_chip.dart';
import '../../../shared/widgets/network_photo.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../profile_models.dart';
import '../profile_provider.dart';
import '../widgets/verification_card.dart';
import '../widgets/profile_story.dart';
import '../widgets/interest_editor.dart';
import '../widgets/travel_mode.dart';

/// Your profile as other people see it. Changes are made in the editor.
class ProfileViewScreen extends ConsumerStatefulWidget {
  const ProfileViewScreen({super.key});

  @override
  ConsumerState<ProfileViewScreen> createState() => _ProfileViewScreenState();
}

class _ProfileViewScreenState extends ConsumerState<ProfileViewScreen> {
  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (ref.read(profileProvider).profile == null) {
        ref.read(profileProvider.notifier).load();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(profileProvider);
    final profile = state.profile;

    if (state.loading && profile == null) {
      return Scaffold(
        body: ScreenBackdrop(
          child: Center(child: CircularProgressIndicator(color: AppColors.primary)),
        ),
      );
    }

    if (profile == null) {
      return Scaffold(
        body: ScreenBackdrop(
          child: Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text("Couldn't load profile.", style: AppTypography.body),
                const SizedBox(height: AppSpacing.md),
                TextButton(
                  onPressed: () => ref.read(profileProvider.notifier).load(),
                  child: const Text('Retry'),
                ),
              ],
            ),
          ),
        ),
      );
    }

    final age = ageFromBirthDate(profile.birthDate);
    final cover = profile.photos.isNotEmpty ? profile.photos.first.url : null;
    final grad = AppGradients.pickProfileGradient(profile.displayName);

    return Scaffold(
      body: ScreenBackdrop(
        underNavBar: true,
        child: SingleChildScrollView(
          padding: EdgeInsets.only(
            bottom: AppSpacing.xxxl + ScreenBackdrop.navBarSpace(context),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(AppSpacing.xl, AppSpacing.xl, AppSpacing.xl, 0),
                child: AspectRatio(
                  aspectRatio: 0.95,
                  child: Container(
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(AppRadius.xl),
                      boxShadow: AppShadows.medium,
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        if (cover != null)
                          NetworkPhoto(cover)
                        else
                          Container(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                colors: grad,
                                begin: Alignment.topLeft,
                                end: Alignment.bottomRight,
                              ),
                            ),
                            alignment: Alignment.center,
                            child: Text(
                              profile.displayName.isEmpty
                                  ? '?'
                                  : profile.displayName[0].toUpperCase(),
                              style: const TextStyle(
                                fontSize: 120,
                                fontWeight: FontWeight.w800,
                                color: Color(0x99FFFFFF),
                              ),
                            ),
                          ),
                        const Positioned(
                          left: 0,
                          right: 0,
                          bottom: 0,
                          height: 180,
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                begin: Alignment.topCenter,
                                end: Alignment.bottomCenter,
                                colors: [Colors.transparent, Color(0xC7241019)],
                              ),
                            ),
                          ),
                        ),
                        Positioned(
                          left: AppSpacing.lg,
                          right: AppSpacing.lg,
                          bottom: AppSpacing.lg,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Flexible(
                                    child: RichText(
                                      text: TextSpan(
                                        style: AppTypography.display.copyWith(color: AppColors.white),
                                        children: [
                                          TextSpan(text: profile.displayName),
                                          if (age != null)
                                            TextSpan(
                                              text: ', $age',
                                              style: const TextStyle(color: Color(0xD9FFFFFF)),
                                            ),
                                        ],
                                      ),
                                    ),
                                  ),
                                  if (profile.verified) ...[
                                    const SizedBox(width: AppSpacing.sm),
                                    const Icon(
                                      Icons.verified,
                                      color: AppColors.white,
                                      size: 26,
                                      semanticLabel: 'Verified',
                                    ),
                                  ],
                                ],
                              ),
                              if (profile.city != null && profile.city!.isNotEmpty) ...[
                                const SizedBox(height: 4),
                                Text(
                                  profile.city!,
                                  style: AppTypography.body.copyWith(
                                    color: const Color(0xEBFFFFFF),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                        Positioned(
                          top: AppSpacing.md,
                          right: AppSpacing.md,
                          child: Row(
                            spacing: AppSpacing.sm,
                            children: [
                              _coverButton('Edit profile', Icons.edit_outlined, '/profile/edit'),
                              _coverButton(
                                'Settings',
                                Icons.settings_outlined,
                                '/profile/settings',
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(AppSpacing.xl, AppSpacing.xl, AppSpacing.xl, 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (!profile.visible) _visibilityCard(profile.missingForVisibility),
                    if (!profile.verified && profile.photos.isNotEmpty)
                      VerificationCard(status: profile.verification),
                    if (profile.intent != null) ...[
                      InfoChip(
                        intentLabels[profile.intent] ?? profile.intent!,
                        icon: Icons.search_rounded,
                      ),
                      const SizedBox(height: AppSpacing.lg),
                    ],
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: const Icon(Icons.flight_takeoff_rounded),
                      title: const Text('Travel Mode'),
                      subtitle: Text(profile.visiting ?? 'Explore another city before you arrive'),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => openTravelMode(context),
                    ),
                    ProfileStory(
                      bio: profile.bio,
                      prompts: profile.prompts,
                      photoUrls: [for (final photo in profile.photos.skip(1)) photo.url],
                      interests: profile.interests,
                      onEditInterests: () => editProfileInterests(context, profile.interests),
                      languages: profile.languages,
                      onEditLanguages: () => editProfileLanguages(context, profile.languages),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _visibilityCard(List<String> missing) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: AppSpacing.xl),
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: Border.all(color: AppColors.primary),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text("Others can't see you yet", style: AppTypography.h2),
          const SizedBox(height: AppSpacing.xs),
          Text(
            missing.isEmpty
                ? 'Everything is filled in. Save your profile to go live.'
                : 'Finish these to show up in Discover and use Live.',
            style: AppTypography.body.copyWith(color: AppColors.textSecondary),
          ),
          for (final item in missing)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.md),
              child: Row(
                children: [
                  Icon(Icons.radio_button_unchecked, size: 20, color: AppColors.primaryAccent),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(child: Text(item, style: AppTypography.bodyMedium)),
                ],
              ),
            ),
          const SizedBox(height: AppSpacing.lg),
          PrimaryButton(
            title: 'Finish my profile',
            onPressed: () => context.push('/profile/edit'),
          ),
        ],
      ),
    );
  }

  /// Dark enough to read on any photo.
  Widget _coverButton(String label, IconData icon, String route) {
    return IconButton(
      tooltip: label,
      onPressed: () => context.push(route),
      style: IconButton.styleFrom(
        fixedSize: const Size.square(48),
        backgroundColor: const Color(0x8C241019),
        foregroundColor: AppColors.white,
      ),
      icon: Icon(icon, size: 22),
    );
  }
}
