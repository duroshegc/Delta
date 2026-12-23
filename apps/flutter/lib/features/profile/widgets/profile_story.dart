import 'package:flutter/material.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/info_chip.dart';
import '../../../shared/widgets/network_photo.dart';
import '../profile_models.dart';

/// A profile the way people read it: the bio, then answers and photos in turn,
/// then interests. Used for your own profile and for everyone else's.
class ProfileStory extends StatelessWidget {
  const ProfileStory({
    super.key,
    required this.bio,
    required this.prompts,
    required this.photoUrls,
    required this.interests,
    this.sharedInterests = const [],
  });

  final String bio;
  final List<ProfilePrompt> prompts;

  /// Every photo after the cover.
  final List<String> photoUrls;
  final List<String> interests;
  final List<String> sharedInterests;

  @override
  Widget build(BuildContext context) {
    final rows = prompts.length > photoUrls.length ? prompts.length : photoUrls.length;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: AppSpacing.lg,
      children: [
        if (bio.isNotEmpty) Text(bio, style: AppTypography.body.copyWith(fontSize: 16)),
        for (var i = 0; i < rows; i++) ...[
          if (i < prompts.length) _PromptCard(prompts[i]),
          if (i < photoUrls.length)
            ClipRRect(
              borderRadius: BorderRadius.circular(AppRadius.lg),
              child: AspectRatio(aspectRatio: 0.9, child: NetworkPhoto(photoUrls[i])),
            ),
        ],
        if (interests.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: AppSpacing.sm),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: AppSpacing.md,
              children: [
                Text('Interests', style: AppTypography.h2),
                Wrap(
                  spacing: AppSpacing.sm,
                  runSpacing: AppSpacing.sm,
                  children: [
                    for (final interest in interests)
                      InfoChip(interest, highlight: sharedInterests.contains(interest)),
                  ],
                ),
              ],
            ),
          ),
      ],
    );
  }
}

class _PromptCard extends StatelessWidget {
  const _PromptCard(this.prompt);

  final ProfilePrompt prompt;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: AppShadows.edge,
        boxShadow: AppShadows.soft,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            prompt.question,
            style: AppTypography.label.copyWith(color: AppColors.textSecondary),
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(prompt.answer, style: AppTypography.h2),
        ],
      ),
    );
  }
}
