import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/info_chip.dart';
import '../../profile/profile_models.dart';
import '../../profile/shared_interests.dart';
import '../../profile/widgets/profile_story.dart';
import '../discovery_provider.dart';
import 'photo_comment.dart';

/// Shows someone's whole profile: every photo, their bio, prompts and interests.
///
/// [fromDeck] is for someone the member can still like. It returns the comment
/// they wrote on a photo, if any.
Future<PhotoComment?> showMemberProfile(
  BuildContext context,
  DiscoveryCard card, {
  bool fromDeck = false,
}) {
  return showModalBottomSheet<PhotoComment>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    useRootNavigator: true,
    backgroundColor: AppColors.sheet,
    clipBehavior: Clip.antiAlias,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.xl)),
    ),
    builder: (_) => DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.92,
      minChildSize: 0.5,
      maxChildSize: 1,
      builder: (_, controller) => _MemberProfile(
        card: card,
        controller: controller,
        onReport: fromDeck ? () => context.go('/discover/report/${card.userId}') : null,
      ),
    ),
  );
}

class _MemberProfile extends ConsumerWidget {
  const _MemberProfile({required this.card, required this.controller, this.onReport});

  final DiscoveryCard card;
  final ScrollController controller;

  /// Set in the deck, where photos can be commented on too.
  final VoidCallback? onReport;

  Future<void> _comment(BuildContext context, DiscoveryPhoto photo) async {
    final comment = await writePhotoComment(context, card, photo);
    if (comment != null && context.mounted) Navigator.pop(context, comment);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final photos = card.photos;
    final shared = sharedInterests(ref, card.interests);
    return Stack(
      children: [
        ListView(
          controller: controller,
          padding: const EdgeInsets.only(bottom: AppSpacing.xxxl),
          children: [
            if (photos.isNotEmpty)
              AspectRatio(
                aspectRatio: 0.85,
                child: CommentablePhoto(
                  photos.first.url,
                  onComment: onReport == null ? null : () => _comment(context, photos.first),
                ),
              ),
            Padding(
              padding: const EdgeInsets.all(AppSpacing.xl),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text('${card.displayName}, ${card.age}', style: AppTypography.display),
                      ),
                      if (card.verified) ...[
                        const SizedBox(width: AppSpacing.sm),
                        Icon(Icons.verified, color: AppColors.liveDim, size: 26),
                      ],
                    ],
                  ),
                  const SizedBox(height: AppSpacing.md),
                  Wrap(
                    spacing: AppSpacing.sm,
                    runSpacing: AppSpacing.sm,
                    children: [
                      if (card.pick)
                        const InfoChip(
                          'Picked for you both today',
                          icon: Icons.auto_awesome_rounded,
                          highlight: true,
                        ),
                      if (card.intent != null)
                        InfoChip(
                          intentLabels[card.intent] ?? card.intent!,
                          icon: Icons.search_rounded,
                        ),
                      if (!card.verified)
                        const InfoChip('Not verified yet', icon: Icons.shield_outlined),
                      if (card.city?.isNotEmpty ?? false)
                        InfoChip(card.city!, icon: Icons.place_outlined),
                    ],
                  ),
                  if (card.comment case final comment?) ...[
                    const SizedBox(height: AppSpacing.lg),
                    ReceivedComment(comment),
                  ],
                  if (shared.isNotEmpty) ...[
                    const SizedBox(height: AppSpacing.lg),
                    _SharedCard(shared),
                  ],
                  const SizedBox(height: AppSpacing.lg),
                  ProfileStory(
                    bio: card.bio,
                    prompts: card.prompts,
                    photoUrls: [for (final photo in photos.skip(1)) photo.url],
                    onCommentPhoto: onReport == null
                        ? null
                        : (index) => _comment(context, photos[index + 1]),
                    interests: card.interests,
                    languages: card.languages,
                    sharedInterests: shared,
                  ),
                  if (onReport != null) ...[
                    const SizedBox(height: AppSpacing.xl),
                    Center(
                      child: TextButton(
                        onPressed: () {
                          Navigator.pop(context);
                          onReport!();
                        },
                        child: Text('Report or block', style: TextStyle(color: AppColors.danger)),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
        Positioned(
          top: AppSpacing.base,
          right: AppSpacing.base,
          child: IconButton.filled(
            tooltip: 'Close profile',
            onPressed: () => Navigator.pop(context),
            style: IconButton.styleFrom(
              backgroundColor: const Color(0x99241019),
              foregroundColor: AppColors.white,
            ),
            icon: const Icon(Icons.keyboard_arrow_down),
          ),
        ),
      ],
    );
  }
}

class _SharedCard extends StatelessWidget {
  const _SharedCard(this.interests);

  final List<String> interests;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(AppSpacing.base),
      decoration: BoxDecoration(
        color: AppColors.primaryGlow,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Row(
        children: [
          Icon(Icons.favorite_rounded, color: AppColors.primaryAccent, size: 22),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Text(
              'You both like ${joinNaturally(interests)}',
              style: AppTypography.h3.copyWith(color: AppColors.primaryDim),
            ),
          ),
        ],
      ),
    );
  }
}
