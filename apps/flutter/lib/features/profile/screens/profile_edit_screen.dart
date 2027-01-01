import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/delta_text_field.dart';
import '../../../shared/widgets/interest_picker.dart';
import '../../../shared/widgets/language_picker.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/select_chip.dart';
import '../profile_models.dart';
import '../profile_provider.dart';
import '../widgets/photo_grid.dart';

class ProfileEditScreen extends ConsumerStatefulWidget {
  const ProfileEditScreen({super.key});

  @override
  ConsumerState<ProfileEditScreen> createState() => _ProfileEditScreenState();
}

class _ProfileEditScreenState extends ConsumerState<ProfileEditScreen> {
  late final TextEditingController _nameCtrl;
  late final TextEditingController _bioCtrl;
  late List<String> _interests;
  late List<String> _languages;
  late final List<String> _promptQuestions;
  late final List<TextEditingController> _promptCtrls;
  String? _gender;
  late List<String> _interestedIn;
  String? _intent;
  late RangeValues _ages;
  late int _distanceKm;
  late final Set<String> _strict;

  static const _genders = ['female', 'male', 'nonbinary', 'other'];
  static const _intents = ['serious', 'casual', 'friendship', 'networking'];

  @override
  void initState() {
    super.initState();
    final p = ref.read(profileProvider).profile;
    _nameCtrl = TextEditingController(text: p?.displayName ?? '');
    _bioCtrl = TextEditingController(text: p?.bio ?? '');
    _interests = List<String>.from(p?.interests ?? const []);
    _languages = p?.languages ?? const [];
    final prompts = p?.prompts ?? const <ProfilePrompt>[];
    final unused = promptQuestions.where((q) => !prompts.any((x) => x.question == q)).iterator;
    _promptQuestions = List.generate(promptCount, (i) {
      if (i < prompts.length) return prompts[i].question;
      unused.moveNext();
      return unused.current;
    });
    _promptCtrls = List.generate(
      promptCount,
      (i) => TextEditingController(text: i < prompts.length ? prompts[i].answer : ''),
    );
    _gender = p?.gender;
    _interestedIn = List<String>.from(p?.interestedIn ?? const []);
    _intent = p?.intent;
    _ages = RangeValues((p?.ageMin ?? 18).toDouble(), (p?.ageMax ?? 100).toDouble());
    _distanceKm = p?.distanceKm ?? 50;
    _strict = {...?p?.dealbreakers};
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _bioCtrl.dispose();
    for (final ctrl in _promptCtrls) {
      ctrl.dispose();
    }
    super.dispose();
  }

  String? _problem(List<ProfilePrompt> prompts) {
    final current = ref.read(profileProvider).profile;
    final bio = _bioCtrl.text.trim();
    if (_nameCtrl.text.trim().length < 2) return 'Your name needs at least 2 characters.';
    if (bio.length < minTextLength && (bio.isNotEmpty || (current?.bio.isNotEmpty ?? false))) {
      return 'Your bio needs at least $minTextLength characters.';
    }
    if ((_interests.isNotEmpty || (current?.interests.isNotEmpty ?? false)) &&
        (_interests.length < minInterests || _interests.length > maxInterests)) {
      return 'Pick $minInterests to $maxInterests interests.';
    }
    if ((prompts.isNotEmpty || (current?.prompts.isNotEmpty ?? false)) &&
        (prompts.length != promptCount || prompts.any((p) => p.answer.length < minTextLength))) {
      return 'Answer all $promptCount prompts with at least $minTextLength characters each.';
    }
    if (_interestedIn.isEmpty) return 'Choose who you are interested in.';
    return null;
  }

  Future<void> _save() async {
    final prompts = [
      for (var i = 0; i < promptCount; i++)
        if (_promptCtrls[i].text.trim().isNotEmpty)
          ProfilePrompt(question: _promptQuestions[i], answer: _promptCtrls[i].text.trim()),
    ];
    final problem = _problem(prompts);
    if (problem != null) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(problem)));
      return;
    }
    ref.read(profileProvider.notifier).setDraft(
          ProfileDraft(
            displayName: _nameCtrl.text.trim(),
            bio: _bioCtrl.text.trim(),
            interests: _interests,
            languages: _languages,
            prompts: prompts,
            gender: _gender,
            interestedIn: _interestedIn,
            intent: _intent,
            ageRange: (min: _ages.start.round(), max: _ages.end.round()),
            distanceKm: _distanceKm,
            dealbreakers: _strict.toList(),
          ),
        );
    try {
      await ref.read(profileProvider.notifier).save();
      if (mounted) context.pop();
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

    return Scaffold(
      appBar: AppBar(title: const Text('Edit profile')),
      body: Column(
        children: [
          Expanded(
            child: SingleChildScrollView(
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              padding: const EdgeInsets.all(AppSpacing.xl),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Your photos', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.md),
                  const PhotoGrid(),
                  const SizedBox(height: AppSpacing.xl),
                  DeltaTextField(
                    controller: _nameCtrl,
                    label: 'Display name',
                    placeholder: 'Your name',
                    textCapitalization: TextCapitalization.words,
                  ),
                  DeltaTextField(
                    controller: _bioCtrl,
                    label: 'Bio',
                    placeholder: 'A few words about you…',
                    maxLines: 4,
                    maxLength: 500,
                    hint: 'At least $minTextLength characters',
                  ),
                  Text('Interests', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.xs),
                  Text(
                    'Pick $minInterests to $maxInterests for your profile and shared-interest calls.',
                    style: AppTypography.caption,
                  ),
                  const SizedBox(height: AppSpacing.md),
                  InterestPicker(
                    selected: _interests,
                    max: maxInterests,
                    onChanged: (interests) => setState(() => _interests = interests),
                  ),
                  const SizedBox(height: AppSpacing.lg),
                  Text('Languages', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.md),
                  LanguagePicker(
                    selected: _languages,
                    onChanged: (languages) => setState(() => _languages = languages),
                  ),
                  const SizedBox(height: AppSpacing.lg),
                  Text('In your own words', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.xs),
                  Text(
                    'Answer all $promptCount so people can see your profile.',
                    style: AppTypography.caption,
                  ),
                  for (var i = 0; i < promptCount; i++) ...[
                    DropdownButton<String>(
                      value: _promptQuestions[i],
                      isExpanded: true,
                      underline: const SizedBox.shrink(),
                      style: AppTypography.bodyMedium,
                      items: [
                        for (final q in promptQuestions)
                          if (q == _promptQuestions[i] || !_promptQuestions.contains(q))
                            DropdownMenuItem(value: q, child: Text(q)),
                      ],
                      onChanged: (q) => setState(() => _promptQuestions[i] = q!),
                    ),
                    DeltaTextField(
                      controller: _promptCtrls[i],
                      placeholder: 'Your answer',
                      maxLines: 2,
                      maxLength: 300,
                      textCapitalization: TextCapitalization.sentences,
                    ),
                  ],
                  Text('I am a', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.md),
                  Wrap(
                    spacing: AppSpacing.sm,
                    runSpacing: AppSpacing.sm,
                    children: _genders
                        .map(
                          (g) => SelectChip(
                            label: genderLabels[g] ?? g,
                            selected: _gender == g,
                            onTap: () => setState(() => _gender = g),
                          ),
                        )
                        .toList(),
                  ),
                  const SizedBox(height: AppSpacing.lg),
                  Text('I would like to meet', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.md),
                  Wrap(
                    spacing: AppSpacing.sm,
                    runSpacing: AppSpacing.sm,
                    children: _genders
                        .map(
                          (g) => SelectChip(
                            label: genderPluralLabels[g] ?? g,
                            selected: _interestedIn.contains(g),
                            onTap: () => setState(() {
                              if (_interestedIn.contains(g)) {
                                _interestedIn.remove(g);
                              } else {
                                _interestedIn.add(g);
                              }
                            }),
                          ),
                        )
                        .toList(),
                  ),
                  const SizedBox(height: AppSpacing.lg),
                  Text('Discovery and live calls', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.sm),
                  Text('Ages ${_ages.start.round()} to ${_ages.end.round()}'),
                  RangeSlider(
                    min: 18, max: 100, divisions: 82, values: _ages,
                    labels: RangeLabels('${_ages.start.round()}', '${_ages.end.round()}'),
                    onChanged: (ages) => setState(() => _ages = ages),
                  ),
                  Text('Within $_distanceKm km'),
                  Slider(
                    min: 1, max: 500, divisions: 499, value: _distanceKm.toDouble(),
                    label: '$_distanceKm km',
                    onChanged: (value) => setState(() => _distanceKm = value.round()),
                  ),
                  const SizedBox(height: AppSpacing.lg),
                  Text('I am hoping for', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.md),
                  Wrap(
                    spacing: AppSpacing.sm,
                    runSpacing: AppSpacing.sm,
                    children: _intents
                        .map(
                          (i) => SelectChip(
                            label: intentLabels[i] ?? i,
                            selected: _intent == i,
                            onTap: () => setState(() => _intent = i),
                          ),
                        )
                        .toList(),
                  ),
                  const SizedBox(height: AppSpacing.lg),
                  Text('Dealbreakers', style: AppTypography.h3),
                  const SizedBox(height: AppSpacing.sm),
                  const Text(
                    'Require these preferences for new connections, including calls with someone new. '
                    'This also limits who can see you in Discovery. Your search filters still apply.',
                  ),
                  for (final option in const {
                    'age': 'My age range',
                    'distance': 'My distance limit',
                    'intent': 'Same relationship goal',
                  }.entries)
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(option.value),
                      subtitle: option.key == 'distance'
                          ? const Text('Calls go by the last location each of you shared.')
                          : null,
                      value: _strict.contains(option.key),
                      onChanged: (on) => setState(() {
                        if (on) {
                          _strict.add(option.key);
                        } else {
                          _strict.remove(option.key);
                        }
                      }),
                    ),
                ],
              ),
            ),
          ),
          SafeArea(
            top: false,
            child: Container(
              padding: const EdgeInsets.fromLTRB(
                AppSpacing.xl,
                AppSpacing.md,
                AppSpacing.xl,
                AppSpacing.lg,
              ),
              decoration: BoxDecoration(
                color: AppColors.isGlass ? null : AppColors.background,
                border: Border(top: BorderSide(color: AppColors.surface3, width: 0.7)),
              ),
              child: PrimaryButton(title: 'Save', onPressed: _save, loading: saving),
            ),
          ),
        ],
      ),
    );
  }
}
