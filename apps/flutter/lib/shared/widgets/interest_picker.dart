import 'package:flutter/material.dart';

import '../../core/theme/app_spacing.dart';
import 'delta_text_field.dart';
import 'select_chip.dart';

/// Offered everywhere interests are picked, so that people end up with the same
/// words. Live matching only pairs people whose interests are spelled alike.
const interestSuggestions = <String>[
  'Music',
  'Live music',
  'Travel',
  'Food',
  'Cooking',
  'Coffee',
  'Hiking',
  'Fitness',
  'Running',
  'Art',
  'Design',
  'Photography',
  'Books',
  'Movies',
  'Gaming',
  'Dogs',
];

/// Pick interests by tapping, with room to add your own.
class InterestPicker extends StatefulWidget {
  const InterestPicker({
    super.key,
    required this.selected,
    required this.onChanged,
    required this.max,
  });

  final List<String> selected;
  final ValueChanged<List<String>> onChanged;
  final int max;

  @override
  State<InterestPicker> createState() => _InterestPickerState();
}

class _InterestPickerState extends State<InterestPicker> {
  final _customCtrl = TextEditingController();

  @override
  void dispose() {
    _customCtrl.dispose();
    super.dispose();
  }

  bool _isSelected(String interest) =>
      widget.selected.any((s) => s.toLowerCase() == interest.toLowerCase());

  void _toggle(String interest) {
    if (_isSelected(interest)) {
      widget.onChanged([
        for (final s in widget.selected)
          if (s.toLowerCase() != interest.toLowerCase()) s,
      ]);
    } else if (widget.selected.length < widget.max) {
      widget.onChanged([...widget.selected, interest]);
    } else {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text('You can pick up to ${widget.max}.')));
    }
  }

  void _addCustom() {
    final interest = _customCtrl.text.trim();
    if (interest.isEmpty) return;
    _customCtrl.clear();
    if (_isSelected(interest)) return;
    final known = interestSuggestions
        .where((s) => s.toLowerCase() == interest.toLowerCase())
        .firstOrNull;
    _toggle(known ?? interest);
  }

  @override
  Widget build(BuildContext context) {
    final custom = widget.selected.where(
      (s) => !interestSuggestions.any((k) => k.toLowerCase() == s.toLowerCase()),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: AppSpacing.sm,
          runSpacing: AppSpacing.sm,
          children: [
            for (final interest in [...interestSuggestions, ...custom])
              SelectChip(
                label: interest,
                selected: _isSelected(interest),
                onTap: () => _toggle(interest),
              ),
          ],
        ),
        const SizedBox(height: AppSpacing.md),
        DeltaTextField(
          controller: _customCtrl,
          placeholder: 'Add your own',
          iconLeft: Icons.add,
          maxLength: 50,
          textCapitalization: TextCapitalization.sentences,
          onSubmitted: (_) => _addCustom(),
        ),
      ],
    );
  }
}
