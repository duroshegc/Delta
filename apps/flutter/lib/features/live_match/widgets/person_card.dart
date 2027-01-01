import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../discovery/discovery_provider.dart';
import '../../discovery/widgets/member_profile_sheet.dart';
import '../../profile/shared_interests.dart';
import '../live_match_api.dart';

/// Their whole profile, before you decide to talk to them.
Future<void> openPersonProfile(BuildContext context, WidgetRef ref, LivePerson person) async {
  try {
    final card = await ref.read(memberProvider(person.userId).future);
    if (context.mounted) showMemberProfile(context, card).ignore();
  } catch (err) {
    if (!context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(getApiErrorMessage(err, 'Could not open this profile'))),
    );
  }
}

/// Someone to talk to, with the one thing you can do next.
class PersonCard extends StatelessWidget {
  const PersonCard({
    super.key,
    required this.person,
    required this.shared,
    required this.action,
    required this.onOpen,
    required this.onAction,
    this.icon = Icons.waving_hand_rounded,
  });

  final LivePerson person;
  final List<String> shared;
  final String action;
  final VoidCallback onOpen;
  final VoidCallback? onAction;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final place = describePlace(city: person.city, country: person.country);
    final topics = (shared.isEmpty ? person.interests : shared).take(3).toList();
    return Material(
      color: AppColors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.lg),
        side: BorderSide(color: AppColors.surface3),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onOpen,
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.md),
          child: Row(
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.md),
                child: SizedBox(
                  width: 104,
                  height: 136,
                  child: Image.network(
                    person.photos.firstOrNull ?? '',
                    fit: BoxFit.cover,
                    semanticLabel: 'Photo of ${person.name}',
                    errorBuilder: (_, _, _) => ColoredBox(
                      color: AppColors.liveGlow,
                      child: Icon(Icons.person_rounded, size: 44, color: AppColors.liveDim),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            person.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.h3,
                          ),
                        ),
                        if (person.verified) ...[
                          const SizedBox(width: 4),
                          Icon(Icons.verified_rounded, size: 18, color: AppColors.liveDim, semanticLabel: 'Verified'),
                        ],
                      ],
                    ),
                    if (place.isNotEmpty)
                      Text(
                        place,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTypography.caption,
                      ),
                    if (topics.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        '${shared.isEmpty ? 'Likes' : 'You both like'} ${joinNaturally(topics)}',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                      ),
                    ],
                    const SizedBox(height: AppSpacing.sm),
                    FilledButton.icon(
                      onPressed: onAction,
                      style: FilledButton.styleFrom(
                        backgroundColor: AppColors.live,
                        foregroundColor: AppColors.white,
                        minimumSize: const Size(0, 44),
                      ),
                      icon: Icon(icon, size: 18),
                      label: Text(action, maxLines: 1, overflow: TextOverflow.ellipsis),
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
}
