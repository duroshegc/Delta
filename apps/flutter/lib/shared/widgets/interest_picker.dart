import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';

const interestGroups = <String, (IconData, List<String>)>{
  'Outdoors': (
    Icons.landscape_outlined,
    [
      'Hiking',
      'Camping',
      'Travel',
      'Road trips',
      'Kayaking',
      'Beaches',
      'Stargazing',
      'Gardening',
      'Skiing',
      'Birdwatching',
    ],
  ),
  'Food & drink': (
    Icons.restaurant_outlined,
    [
      'Food',
      'Cooking',
      'Coffee',
      'Baking',
      'Brunch',
      'Street food',
      'Sushi',
      'Tea',
      'Farmers markets',
      'Trying new restaurants',
    ],
  ),
  'Music': (
    Icons.headphones_rounded,
    [
      'Music',
      'Live music',
      'Festivals',
      'Karaoke',
      'Indie',
      'Hip-hop',
      'Jazz',
      'Electronic music',
      'Playing guitar',
      'Vinyl',
    ],
  ),
  'Active': (
    Icons.directions_run,
    [
      'Fitness',
      'Running',
      'Yoga',
      'Pilates',
      'Climbing',
      'Cycling',
      'Tennis',
      'Pickleball',
      'Swimming',
      'Basketball',
      'Soccer',
      'Dancing',
    ],
  ),
  'Creative': (
    Icons.palette_outlined,
    [
      'Art',
      'Design',
      'Photography',
      'Pottery',
      'Painting',
      'Drawing',
      'Writing',
      'Fashion',
      'Knitting',
      'DIY',
    ],
  ),
  'Culture': (
    Icons.local_movies_outlined,
    [
      'Movies',
      'Books',
      'Museums',
      'Comedy',
      'Theater',
      'Anime',
      'Podcasts',
      'Documentaries',
      'Poetry',
      'Languages',
    ],
  ),
  'Games & tech': (
    Icons.sports_esports_outlined,
    [
      'Gaming',
      'Board games',
      'Chess',
      'Trivia',
      'Puzzles',
      'Coding',
      'Tabletop RPGs',
      'Escape rooms',
      'Science',
    ],
  ),
  'Everyday': (
    Icons.pets_outlined,
    [
      'Dogs',
      'Cats',
      'Volunteering',
      'Thrifting',
      'Meditation',
      'Plants',
      'Picnics',
      'Mindfulness',
      'Family time',
      'Long walks',
    ],
  ),
};

String cleanInterest(String value) => value.trim().replaceAll(RegExp(r'\s+'), ' ');
String interestKey(String value) => cleanInterest(value).toLowerCase();

final _catalog = {
  for (final group in interestGroups.values)
    for (final topic in group.$2) interestKey(topic): (topic, group.$1),
};

IconData interestIcon(String value) => _catalog[interestKey(value)]?.$2 ?? Icons.tag_rounded;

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
  final _search = TextEditingController();
  String? _category;

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _add(String value) {
    final key = interestKey(value);
    if (key.isEmpty ||
        widget.selected.length >= widget.max ||
        widget.selected.any((s) => interestKey(s) == key)) {
      return;
    }
    final topic = _catalog[key]?.$1 ?? cleanInterest(value);
    if (topic.length > 50) return;
    widget.onChanged([...widget.selected, topic]);
    setState(_search.clear);
  }

  @override
  Widget build(BuildContext context) {
    final selected = widget.selected.map(interestKey).toSet();
    final query = interestKey(_search.text);
    final full = selected.length >= widget.max;
    final choices = query.isNotEmpty
        ? _catalog.values.where((e) => interestKey(e.$1).contains(query)).map((e) => e.$1)
        : interestGroups[_category]?.$2 ??
              [for (final group in interestGroups.values) ...group.$2.take(2)];
    final custom = query.isNotEmpty && !_catalog.containsKey(query) && !selected.contains(query);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: AppSpacing.md,
      children: [
        Text(
          full
              ? 'Remove an interest to add another'
              : '${selected.length} of ${widget.max} selected',
          style: AppTypography.label,
        ),
        if (selected.isNotEmpty)
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: 4,
            children: [
              for (final topic in widget.selected)
                InputChip(
                  label: Text(topic, overflow: TextOverflow.ellipsis),
                  avatar: Icon(interestIcon(topic), size: 17, color: AppColors.primaryDim),
                  backgroundColor: AppColors.primaryGlow,
                  deleteIcon: const Icon(Icons.close, size: 16),
                  deleteButtonTooltipMessage: 'Remove $topic',
                  onDeleted: () => widget.onChanged([
                    for (final other in widget.selected)
                      if (interestKey(other) != interestKey(topic)) other,
                  ]),
                ),
            ],
          ),
        if (!full) ...[
          TextField(
            controller: _search,
            maxLength: 50,
            textCapitalization: TextCapitalization.sentences,
            onChanged: (_) => setState(() {}),
            onSubmitted: _add,
            decoration: InputDecoration(
              hintText: 'Search or add an interest',
              prefixIcon: const Icon(Icons.search),
              counterText: '',
              suffixIcon: query.isEmpty
                  ? null
                  : IconButton(
                      tooltip: 'Clear search',
                      icon: const Icon(Icons.close),
                      onPressed: () => setState(_search.clear),
                    ),
            ),
          ),
          if (query.isEmpty)
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                spacing: AppSpacing.sm,
                children: [
                  for (final name in [null, ...interestGroups.keys])
                    ChoiceChip(
                      label: Text(name ?? 'Explore'),
                      selected: name == _category,
                      showCheckmark: false,
                      onSelected: (_) => setState(() => _category = name),
                    ),
                ],
              ),
            ),
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: 4,
            children: [
              for (final topic in choices)
                if (!selected.contains(interestKey(topic)))
                  ActionChip(
                    avatar: Icon(interestIcon(topic), size: 17),
                    label: Text(topic),
                    onPressed: () => _add(topic),
                  ),
              if (custom && cleanInterest(_search.text).length <= 50)
                ActionChip(
                  avatar: const Icon(Icons.add, size: 17),
                  label: Text(
                    'Add "${cleanInterest(_search.text)}"',
                    overflow: TextOverflow.ellipsis,
                  ),
                  onPressed: () => _add(_search.text),
                ),
            ],
          ),
        ],
      ],
    );
  }
}
