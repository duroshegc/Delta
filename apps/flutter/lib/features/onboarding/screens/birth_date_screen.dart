import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../../../shared/widgets/delta_text_field.dart';
import '../../../shared/widgets/onboarding_shell.dart';
import '../../profile/profile_models.dart';
import '../../profile/profile_provider.dart';

class OnboardingBirthDateScreen extends ConsumerStatefulWidget {
  const OnboardingBirthDateScreen({super.key});

  @override
  ConsumerState<OnboardingBirthDateScreen> createState() =>
      _OnboardingBirthDateScreenState();
}

class _OnboardingBirthDateScreenState extends ConsumerState<OnboardingBirthDateScreen> {
  late final TextEditingController _ctrl;

  @override
  void initState() {
    super.initState();
    final state = ref.read(profileProvider);
    _ctrl = TextEditingController(
      text: state.draft.birthDate ?? state.profile?.birthDate ?? '',
    );
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final value = _ctrl.text;
    final age = ageFromBirthDate(value);
    final error = value.isNotEmpty && value.length < 10
        ? 'Use YYYY-MM-DD'
        : value.length == 10 && age == null
            ? 'Enter a real date'
            : age != null && age < 18
                ? 'You must be 18+'
                : age != null && age > 100
                    ? 'Enter an age under 100'
                    : null;
    final valid = age != null && age >= 18 && age <= 100;

    return Scaffold(
      appBar: AppBar(),
      extendBodyBehindAppBar: true,
      body: OnboardingShell(
        step: 2,
        total: 3,
        eyebrow: 'Your birthday',
        title: 'When were you born?',
        subtitle: 'You must be 18 or older to use Delta.',
        ctaTitle: 'Continue',
        ctaDisabled: !valid,
        onCta: () {
          ref.read(profileProvider.notifier).setDraft(ProfileDraft(birthDate: value));
          context.push('/onboarding/identity');
        },
        child: Column(
          children: [
            DeltaTextField(
              controller: _ctrl,
              placeholder: 'YYYY-MM-DD',
              keyboardType: TextInputType.number,
              autofocus: true,
              maxLength: 10,
              error: error,
              iconLeft: Icons.cake_outlined,
              onChanged: (raw) {
                final formatted = formatBirthDateInput(raw);
                if (formatted != raw) {
                  _ctrl.value = TextEditingValue(
                    text: formatted,
                    selection: TextSelection.collapsed(offset: formatted.length),
                  );
                }
                setState(() {});
              },
            ),
            if (valid)
              Container(
                margin: const EdgeInsets.only(top: AppSpacing.md),
                padding: const EdgeInsets.all(AppSpacing.lg),
                decoration: BoxDecoration(
                  color: AppColors.primaryGlow,
                  borderRadius: BorderRadius.circular(AppRadius.lg),
                  border: Border.all(color: AppColors.primary.withValues(alpha: 0.25)),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'Your age',
                      style: AppTypography.label.copyWith(
                        color: AppColors.primaryAccent,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    Text(
                      '$age',
                      style: AppTypography.display.copyWith(
                        color: AppColors.primaryAccent,
                        fontSize: 36,
                      ),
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
