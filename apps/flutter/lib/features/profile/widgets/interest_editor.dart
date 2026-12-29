import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/interest_picker.dart';
import '../../../shared/widgets/primary_button.dart';
import '../profile_models.dart';
import '../profile_provider.dart';

Future<void> editProfileInterests(BuildContext context, List<String> current) =>
    showModalBottomSheet<void>(
      context: context,
      useRootNavigator: true,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _InterestEditor(current),
    );

class _InterestEditor extends ConsumerStatefulWidget {
  const _InterestEditor(this.initial);
  final List<String> initial;

  @override
  ConsumerState<_InterestEditor> createState() => _InterestEditorState();
}

class _InterestEditorState extends ConsumerState<_InterestEditor> {
  late List<String> picked = widget.initial;
  String? error;

  Future<void> _save() async {
    try {
      await ref.read(profileProvider.notifier).saveInterests(picked);
      if (mounted) Navigator.pop(context);
    } catch (err) {
      if (mounted) setState(() => error = getApiErrorMessage(err, 'Could not save interests'));
    }
  }

  @override
  Widget build(BuildContext context) {
    final saving = ref.watch(profileProvider.select((s) => s.saving));
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.lg),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            spacing: AppSpacing.md,
            children: [
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: AppSpacing.md,
                    children: [
                      Text('Your interests', style: AppTypography.h2),
                      const Text(
                        'Choose 3 to 10 things you love. They appear on your profile and help us find people and calls for you.',
                      ),
                      IgnorePointer(
                        ignoring: saving,
                        child: InterestPicker(
                          selected: picked,
                          max: maxInterests,
                          onChanged: (values) => setState(() => picked = values),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              if (error != null) Text(error!),
              PrimaryButton(
                title: 'Save interests',
                loading: saving,
                disabled: picked.length < minInterests || picked.length > maxInterests,
                onPressed: _save,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
