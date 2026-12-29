import 'package:flutter/material.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/info_chip.dart';
import '../../../shared/widgets/network_photo.dart';
import '../../../shared/widgets/interest_picker.dart';
import '../profile_models.dart';

/// A profile the way people read it: the bio and interests, then answers and photos. Used for your own profile and for everyone else's.
class ProfileStory extends StatelessWidget {
  const ProfileStory({
    super.key,
    required this.bio,
    required this.prompts,
    required this.photoUrls,
    required this.interests,
    this.sharedInterests = const [],
    this.onEditInterests,
  });

  final VoidCallback? onEditInterests;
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
        if (interests.isNotEmpty || onEditInterests != null)
          Padding(
            padding: const EdgeInsets.only(top: AppSpacing.sm),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: AppSpacing.md,
              children: [
                Row(children: [
                  Expanded(child: Text('Interests', style: AppTypography.h2)),
                  if (onEditInterests != null)
                    TextButton.icon(onPressed: onEditInterests, icon: const Icon(Icons.edit_outlined, size: 18),
                      label: Text(interests.isEmpty ? 'Add interests' : 'Edit interests')),
                ]),
                if (interests.isEmpty) const Text('Pick a few favorites to find people with something in common.'),
                Wrap(
                  spacing: AppSpacing.sm,
                  runSpacing: AppSpacing.sm,
                  children: [
                    for (final interest in interests)
                      InfoChip(interest, icon: interestIcon(interest), highlight: sharedInterests.contains(interest)),
                  ],
                ),
              ],
            ),
          ),
        for (var i = 0; i < rows; i++) ...[
          if (i < prompts.length) _PromptCard(prompts[i]),
          if (i < photoUrls.length)
            ClipRRect(
              borderRadius: BorderRadius.circular(AppRadius.lg),
              child: AspectRatio(aspectRatio: 0.9, child: NetworkPhoto(photoUrls[i])),
            ),
        ],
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
