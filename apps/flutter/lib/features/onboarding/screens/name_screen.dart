import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../shared/widgets/delta_text_field.dart';
import '../../../shared/widgets/onboarding_shell.dart';
import '../../profile/profile_models.dart';
import '../../profile/profile_provider.dart';

class OnboardingNameScreen extends ConsumerStatefulWidget {
  const OnboardingNameScreen({super.key});

  @override
  ConsumerState<OnboardingNameScreen> createState() => _OnboardingNameScreenState();
}

class _OnboardingNameScreenState extends ConsumerState<OnboardingNameScreen> {
  late final TextEditingController _nameCtrl;

  @override
  void initState() {
    super.initState();
    final state = ref.read(profileProvider);
    _nameCtrl = TextEditingController(
      text: state.draft.displayName ?? state.profile?.displayName ?? '',
    );
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final trimmed = _nameCtrl.text.trim();
    return Scaffold(
      appBar: AppBar(),
      extendBodyBehindAppBar: true,
      body: OnboardingShell(
        step: 1,
        total: 3,
        eyebrow: 'Your name',
        title: 'What should we call you?',
        subtitle: "This is how you'll appear on Delta.",
        ctaTitle: 'Continue',
        ctaDisabled: trimmed.length < 2,
        onCta: () {
          ref.read(profileProvider.notifier).setDraft(ProfileDraft(displayName: trimmed));
          context.push('/onboarding/birth-date');
        },
        child: DeltaTextField(
          controller: _nameCtrl,
          placeholder: 'Your name',
          autofocus: true,
          textCapitalization: TextCapitalization.words,
          iconLeft: Icons.person_outline,
          onChanged: (_) => setState(() {}),
        ),
      ),
    );
  }
}
