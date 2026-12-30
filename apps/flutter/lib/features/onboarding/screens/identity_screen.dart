import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/onboarding_shell.dart';
import '../../../shared/widgets/select_chip.dart';
import '../../../shared/languages.dart';
import '../../../shared/widgets/interest_picker.dart';
import '../../../shared/widgets/language_picker.dart';
import '../../profile/profile_models.dart';
import '../../profile/profile_provider.dart';

class OnboardingIdentityScreen extends ConsumerStatefulWidget {
  const OnboardingIdentityScreen({super.key});

  @override
  ConsumerState<OnboardingIdentityScreen> createState() => _OnboardingIdentityScreenState();
}

class _OnboardingIdentityScreenState extends ConsumerState<OnboardingIdentityScreen> {
  String? _gender;
  late List<String> _interestedIn;
  String? _intent;
  late List<String> _interests;
  late List<String> _languages;

  static const _genders = [
    ('female', 'Woman', Icons.female),
    ('male', 'Man', Icons.male),
    ('nonbinary', 'Non-binary', Icons.transgender),
    ('other', 'Other', Icons.person_outline),
  ];

  static const _intents = [
    ('serious', 'Long-term', Icons.favorite_outline),
    ('casual', 'Short-term', Icons.local_bar_outlined),
    ('friendship', 'Friends', Icons.waving_hand_outlined),
    ('networking', 'Networking', Icons.work_outline),
  ];

  @override
  void initState() {
    super.initState();
    final state = ref.read(profileProvider);
    _gender = state.draft.gender ?? state.profile?.gender;
    _interestedIn = List<String>.from(
      state.draft.interestedIn ?? state.profile?.interestedIn ?? const [],
    );
    _interests = state.draft.interests ?? state.profile?.interests ?? const [];
    final saved = state.draft.languages ?? state.profile?.languages ?? const [];
    _languages = saved.isEmpty ? deviceLanguages() : saved;
    _intent = state.draft.intent ?? state.profile?.intent;
  }

  void _toggleInterestedIn(String value) {
    setState(() {
      if (_interestedIn.contains(value)) {
        _interestedIn.remove(value);
      } else {
        _interestedIn.add(value);
      }
    });
  }

  Future<void> _finish() async {
    if (_gender == null || _interestedIn.isEmpty || _intent == null) return;
    ref.read(profileProvider.notifier).setDraft(
          ProfileDraft(
            gender: _gender,
            interestedIn: _interestedIn,
            intent: _intent,
            interests: _interests,
            languages: _languages,
          ),
        );
    try {
      await ref.read(profileProvider.notifier).save();
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Profile save failed'))),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final saving = ref.watch(profileProvider).saving;
    final canSubmit = _gender != null && _interestedIn.isNotEmpty && _intent != null &&
        (_interests.isEmpty || _interests.length >= minInterests);

    return Scaffold(
      appBar: AppBar(),
      extendBodyBehindAppBar: true,
      body: OnboardingShell(
        step: 3,
        total: 3,
        eyebrow: 'About you',
        title: 'Tell us who you are.',
        subtitle: 'We use this to find better matches.',
        ctaTitle: 'Finish setup',
        ctaIcon: Icons.check,
        ctaLoading: saving,
        ctaDisabled: !canSubmit,
        onCta: _finish,
        child: SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _sectionTitle('I am a'),
              Wrap(
                spacing: AppSpacing.sm,
                runSpacing: AppSpacing.sm,
                children: _genders
                    .map(
                      (g) => SelectChip(
                        label: g.$2,
                        icon: g.$3,
                        selected: _gender == g.$1,
                        onTap: () => setState(() => _gender = g.$1),
                      ),
                    )
                    .toList(),
              ),
              const SizedBox(height: AppSpacing.lg),
              _sectionTitle('I would like to meet'),
              Wrap(
                spacing: AppSpacing.sm,
                runSpacing: AppSpacing.sm,
                children: _genders
                    .map(
                      (g) => SelectChip(
                        label: genderPluralLabels[g.$1] ?? g.$2,
                        icon: g.$3,
                        selected: _interestedIn.contains(g.$1),
                        onTap: () => _toggleInterestedIn(g.$1),
                      ),
                    )
                    .toList(),
              ),
              const SizedBox(height: AppSpacing.lg),
              _sectionTitle('I am hoping for'),
              Wrap(
                spacing: AppSpacing.sm,
                runSpacing: AppSpacing.sm,
                children: _intents
                    .map(
                      (i) => SelectChip(
                        label: i.$2,
                        icon: i.$3,
                        selected: _intent == i.$1,
                        onTap: () => setState(() => _intent = i.$1),
                      ),
                    )
                    .toList(),
              ),
              const SizedBox(height: AppSpacing.lg),
              _sectionTitle('I speak'),
              LanguagePicker(
                selected: _languages,
                onChanged: (values) => setState(() => _languages = values),
              ),
              const SizedBox(height: AppSpacing.lg),
              _sectionTitle('My interests'),
              const Text('Pick 3 to 10 for your profile, or skip for now.'),
              const SizedBox(height: AppSpacing.md),
              InterestPicker(selected: _interests, max: maxInterests,
                onChanged: (values) => setState(() => _interests = values)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _sectionTitle(String text) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Text(
        text,
        style: AppTypography.h3,
      ),
    );
  }
}
