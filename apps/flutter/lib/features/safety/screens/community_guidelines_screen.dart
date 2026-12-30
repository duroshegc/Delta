import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';

class CommunityGuidelinesScreen extends StatelessWidget {
  const CommunityGuidelinesScreen({super.key});

  static const _rules = [
    ('Be real', 'Use your own photos. No catfishing, impersonation, or stolen images.'),
    ('Be respectful', 'No harassment, hate speech, threats, or unwanted explicit content.'),
    ('Be safe', 'Never share financial info or send money. Meet in public for first dates.'),
    ('No solicitation', 'Delta is for dating, not promoting other services or selling products.'),
    ('18 and over only', 'Underage profiles are removed and reported.'),
  ];

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Community')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Community guidelines', style: AppTypography.h1),
            const SizedBox(height: AppSpacing.sm),
            Text(
              "Delta works because people show up authentically and treat each other well. Here's what we expect.",
              style: AppTypography.body.copyWith(color: AppColors.textSecondary),
            ),
            const SizedBox(height: AppSpacing.xl),
            ..._rules.map(
              (r) => Container(
                width: double.infinity,
                margin: const EdgeInsets.only(bottom: AppSpacing.md),
                padding: const EdgeInsets.all(AppSpacing.lg),
                decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(AppRadius.lg),
                  border: AppShadows.edge,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(r.$1, style: AppTypography.h3),
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      r.$2,
                      style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                    ),
                  ],
                ),
              ),
            ),
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(top: AppSpacing.sm),
              padding: const EdgeInsets.all(AppSpacing.lg),
              decoration: BoxDecoration(
                color: AppColors.primaryGlow,
                borderRadius: BorderRadius.circular(AppRadius.lg),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'See something off?',
                    style: AppTypography.h3.copyWith(color: AppColors.primaryDim),
                  ),
                  const SizedBox(height: AppSpacing.xs),
                  Text(
                    'Report from any profile, chat, or live call. Reports stay confidential and our safety team reviews within 24 hours.',
                    style: AppTypography.body,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
