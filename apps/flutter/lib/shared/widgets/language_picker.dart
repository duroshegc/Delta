import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../languages.dart';

class LanguagePicker extends StatefulWidget {
  const LanguagePicker({super.key, required this.selected, required this.onChanged});

  final List<String> selected;
  final ValueChanged<List<String>> onChanged;

  @override
  State<LanguagePicker> createState() => _LanguagePickerState();
}

class _LanguagePickerState extends State<LanguagePicker> {
  final _search = TextEditingController();

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _add(String code) {
    widget.onChanged([...widget.selected, code]);
    setState(_search.clear);
  }

  @override
  Widget build(BuildContext context) {
    final query = _search.text.trim().toLowerCase();
    final open = languageNames.keys.where((code) => !widget.selected.contains(code));
    final choices = query.isEmpty
        ? {...deviceLanguages().where(open.contains), ...open}.take(8)
        : open.where((code) => languageNames[code]!.toLowerCase().contains(query)).take(8);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: AppSpacing.md,
      children: [
        if (widget.selected.isNotEmpty)
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: 4,
            children: [
              for (final code in widget.selected)
                InputChip(
                  label: Text(languageName(code)),
                  avatar: Icon(Icons.translate_rounded, size: 17, color: AppColors.primaryDim),
                  backgroundColor: AppColors.primaryGlow,
                  deleteIcon: const Icon(Icons.close, size: 16),
                  deleteButtonTooltipMessage: 'Remove ${languageName(code)}',
                  onDeleted: () => widget.onChanged([
                    for (final other in widget.selected)
                      if (other != code) other,
                  ]),
                ),
            ],
          ),
        if (widget.selected.length < maxLanguages) ...[
          TextField(
            controller: _search,
            onChanged: (_) => setState(() {}),
            onSubmitted: (_) {
              if (query.isNotEmpty && choices.isNotEmpty) _add(choices.first);
            },
            decoration: const InputDecoration(
              hintText: 'Search languages',
              prefixIcon: Icon(Icons.search),
            ),
          ),
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: 4,
            children: [
              for (final code in choices)
                ActionChip(label: Text(languageName(code)), onPressed: () => _add(code)),
              if (choices.isEmpty) const Text('No language found'),
            ],
          ),
        ],
      ],
    );
  }
}
