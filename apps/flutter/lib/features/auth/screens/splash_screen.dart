import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/primary_button.dart';
import '../auth_provider.dart';

class SplashScreen extends ConsumerWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final unreachable = ref.watch(authProvider).status == AuthStatus.unreachable;
    final auth = ref.read(authProvider.notifier);

    return Scaffold(
      backgroundColor: AppColors.background,
      body: Center(
        child: !unreachable
            ? CircularProgressIndicator(color: AppColors.primary)
            : Padding(
                padding: const EdgeInsets.all(AppSpacing.xl),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text("Can't reach Delta", style: AppTypography.h1),
                    const SizedBox(height: AppSpacing.sm),
                    Text(
                      'Check your connection and try again. You are still signed in.',
                      textAlign: TextAlign.center,
                      style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                    ),
                    const SizedBox(height: AppSpacing.xl),
                    PrimaryButton(title: 'Try again', onPressed: auth.retry),
                    TextButton(onPressed: auth.logout, child: const Text('Sign out')),
                  ],
                ),
              ),
      ),
    );
  }
}
