import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/languages.dart';
import '../../../shared/widgets/interest_picker.dart';
import '../../../shared/widgets/language_picker.dart';
import '../../../shared/widgets/primary_button.dart';
import '../profile_models.dart';
import '../profile_provider.dart';

Future<void> editProfileInterests(BuildContext context, List<String> current) => _edit(
      context,
      _ListEditor(
        initial: current,
        title: 'Your interests',
        message:
            'Choose 3 to 10 things you love. They appear on your profile and help us find people and calls for you.',
        what: 'interests',
        valid: (picked) => picked.length >= minInterests && picked.length <= maxInterests,
        picker: (picked, onChanged) =>
            InterestPicker(selected: picked, max: maxInterests, onChanged: onChanged),
        save: (profile, picked) => profile.saveInterests(picked),
      ),
    );

/// Starts from the languages of the phone. Nothing is stored until they save.
Future<void> editProfileLanguages(BuildContext context, List<String> current) => _edit(
      context,
      _ListEditor(
        initial: current.isEmpty ? deviceLanguages() : current,
        title: 'Languages you speak',
        message:
            'Up to $maxLanguages you can hold a conversation in. They appear on your profile, and calls look for someone you can talk to.',
        what: 'languages',
        valid: (_) => true,
        picker: (picked, onChanged) => LanguagePicker(selected: picked, onChanged: onChanged),
        save: (profile, picked) => profile.saveLanguages(picked),
      ),
    );

Future<void> _edit(BuildContext context, Widget editor) => showModalBottomSheet<void>(
      context: context,
      useRootNavigator: true,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => editor,
    );

class _ListEditor extends ConsumerStatefulWidget {
  const _ListEditor({
    required this.initial,
    required this.title,
    required this.message,
    required this.what,
    required this.valid,
    required this.picker,
    required this.save,
  });

  final List<String> initial;
  final String title;
  final String message;
  final String what;
  final bool Function(List<String> picked) valid;
  final Widget Function(List<String> picked, ValueChanged<List<String>> onChanged) picker;
  final Future<void> Function(ProfileNotifier profile, List<String> picked) save;

  @override
  ConsumerState<_ListEditor> createState() => _ListEditorState();
}

class _ListEditorState extends ConsumerState<_ListEditor> {
  late List<String> picked = widget.initial;
  String? error;

  Future<void> _save() async {
    try {
      await widget.save(ref.read(profileProvider.notifier), picked);
      if (mounted) Navigator.pop(context);
    } catch (err) {
      if (mounted) setState(() => error = getApiErrorMessage(err, 'Could not save ${widget.what}'));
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
                      Text(widget.title, style: AppTypography.h2),
                      Text(widget.message),
                      IgnorePointer(
                        ignoring: saving,
                        child: widget.picker(picked, (values) => setState(() => picked = values)),
                      ),
                    ],
                  ),
                ),
              ),
              if (error != null) Text(error!),
              PrimaryButton(
                title: 'Save ${widget.what}',
                loading: saving,
                disabled: !widget.valid(picked),
                onPressed: _save,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
